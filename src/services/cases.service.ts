import * as Crypto from 'expo-crypto';
import { getDb } from '@/database/db';
import { requirePerm, ForbiddenError, type Session } from '@/security/guard';
import { resolveCaseScope, caseScopeSql } from '@/security/case-scope'; // SECURECASEDESK_FIX_L1_G1_G2
import { queryCases, getCaseById, caseStatusCounts } from '@/modules/cases/cases-query';

export interface CaseItem {
  id: string;
  case_number: string;
  title: string;
  complainant: string | null;
  suspects: string | null;
  case_type: string;
  department_id: string | null;
  officer_id: string | null;
  registration_date: number;
  incident_location: string | null;
  incident_details: string | null;
  status: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  // CASES_V2 (قد تكون null في القضايا القديمة)
  settlement_date: number | null;
  settlement_parties: string | null;
  settlement_notes: string | null;
  outgoing_entity: string | null;
  outgoing_number: string | null;
  outgoing_date: number | null;
  outgoing_subject: string | null;
  incoming_entity: string | null;
  incoming_number: string | null;
  incoming_date: number | null;
  incoming_subject: string | null;
}

export interface CaseOption {
  id: string;
  case_number: string;
  title: string;
}

export interface NewCaseInput {
  caseNumber: string;
  title: string;
  caseType: string;
  complainant: string;
  suspects: string;
  incidentLocation: string;
  incidentDetails: string;
  departmentId: string | null;
}

export class DuplicateCaseError extends Error {
  constructor(public readonly caseNumber: string) {
    super('DUPLICATE_CASE_NUMBER');
    this.name = 'DuplicateCaseError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const DEFAULT_STATUS = 'جديدة';

// status: حالة بعينها أو 'open' (غير المنتهية) أو 'closed_all' (المنتهية) أو 'all'. التصفية في قاعدة البيانات نفسها.
export async function listCases(
  session: Session | null | undefined,
  query: string = '',
  includeArchived: boolean = false,
  status: string = 'all'
): Promise<CaseItem[]> {
  const db = await getDb();
  return queryCases<CaseItem>(db, session, { query, includeArchived, status }); // يفحص الصلاحية والنطاق قبل أي قراءة
}

export async function getCase(session: Session | null | undefined, id: string): Promise<CaseItem | null> {
  return getCaseById<CaseItem>(await getDb(), session, id);
}

export async function getCaseCounts(session: Session | null | undefined, query: string = ''): Promise<Record<string, number>> {
  return caseStatusCounts(await getDb(), session, query);
}

// لقائمة ربط المذكرات بالقضايا: يتطلب صلاحية عرض القضايا ويلتزم بنطاق القسم
export async function listCaseOptions(
  session: Session | null | undefined
): Promise<CaseOption[]> {
  const s = requirePerm(session, 'cases.view');
  const db = await getDb();
  const scope = await resolveCaseScope(db, s);
  const f = caseScopeSql(scope, 'department_id');
  return db.getAllAsync<CaseOption>(
    'SELECT id, case_number, title FROM cases WHERE ' + f.sql + ' ORDER BY created_at DESC', f.args
  );
}

export async function insertCase(
  session: Session | null | undefined,
  input: NewCaseInput
): Promise<string> {
  const s = requirePerm(session, 'cases.add');
  const db = await getDb();
  // L1: المحقق لا يسجّل قضية إلا في قسمه، ومن لا قسم له لا يسجّل شيئاً
  const scope = await resolveCaseScope(db, s);
  if (scope.kind === 'none') throw new ForbiddenError('cases.department');
  let departmentId = input.departmentId;
  if (scope.kind === 'department') {
    if (departmentId && departmentId !== scope.departmentId) throw new ForbiddenError('cases.department');
    departmentId = scope.departmentId;
  }
  const id = Crypto.randomUUID();
  const now = Date.now();
  await db.withTransactionAsync(async () => {
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM cases WHERE case_number = ?',
      [input.caseNumber]
    );
    if (existing) throw new DuplicateCaseError(input.caseNumber);
    await db.runAsync(
      'INSERT INTO cases (id, case_number, title, complainant, suspects, case_type, department_id, officer_id, registration_date, incident_location, incident_details, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        id,
        input.caseNumber,
        input.title,
        input.complainant.trim() || null,
        input.suspects.trim() || null,
        input.caseType,
        departmentId,
        null,
        now,
        input.incidentLocation.trim() || null,
        input.incidentDetails.trim() || null,
        DEFAULT_STATUS,
        s.userId,
        now,
        now,
      ]
    );
  });
  return id;
}

export interface DepartmentOption {
  id: string;
  name: string;
}

// قائمة الأقسام لنموذج القضية: تتطلب صلاحية عرض القضايا
export async function listDepartmentOptions(
  session: Session | null | undefined
): Promise<DepartmentOption[]> {
  const s = requirePerm(session, 'cases.view');
  const db = await getDb();
  const scope = await resolveCaseScope(db, s);
  const f = caseScopeSql(scope, 'id'); // المحقق يرى قسمه وحده في النموذج
  return db.getAllAsync<DepartmentOption>(
    'SELECT id, name FROM departments WHERE is_active = 1 AND ' + f.sql + ' ORDER BY name ASC', f.args
  );
}

// أسماء المستخدمين لمعرّفات محددة (لعرض الضابط المسؤول). تتطلب صلاحية عرض القضايا وتُرجع الأسماء المطلوبة فقط.
export async function getUserNames(session: Session | null | undefined, ids: string[]): Promise<Record<string, string>> {
  requirePerm(session, 'cases.view');
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return {};
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: string; username: string }>(
    'SELECT id, username FROM users WHERE id IN (' + uniq.map(() => '?').join(',') + ')', uniq);
  const out: Record<string, string> = {};
  for (const r of rows) out[r.id] = r.username;
  return out;
}
