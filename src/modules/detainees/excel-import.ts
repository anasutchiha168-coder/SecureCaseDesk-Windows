// SECURECASEDESK_DETAINEES_V22_S1_IMPORT
// استيراد معلومية السجناء (Excel) إلى الأشخاص + فترات الاحتجاز + الحركات.
// SECURECASEDESK_EXCEL_FLEX_V1: استيراد مرن — لا يُرفض أي صف مقروء؛ النقص يُستبدل بـ«غير محدد» مع تنبيه وتقرير.
// المرحلة 1 planImport: دالة نقية بلا قاعدة بيانات (تجربة جافة + تقرير).
// المرحلة 2 runImport : كتابة كاملة في معاملة واحدة (كل شيء أو لا شيء).
// قواعد: لا دمج أشخاص بتشابه الأسماء، ولا تخمين لقيمة غير معروفة (تُحفظ كما هي مع تنبيه).
import { can } from '../../security/permissions';
import type { CoreDb } from './detainees-core';
import { parseFlexibleDate, parseAge } from './import-dates';
import { STATUS_HELD, STATUS_RELEASED, MOVE_ADMISSION, MOVE_RELEASE, REASON_RELEASE, authorityLabel } from './detainees-constants';

export const IMPORT_SOURCE = 'excel_import';
export const IMPORT_REASON = 'استيراد من ملف معلومية السجناء (Excel)';

export interface RawRow {
  excelRow: number; serial: string | null; name: string | null; age: string | null;
  idType: string | null; idNumber: string | null; phone: string | null;
  governorate: string | null; district: string | null; subDistrict: string | null;
  residence: string | null; occupation: string | null; offense: string | null;
  caseRole: string | null; reportNo: string | null; depositAuthority: string | null;
  admission: string | null; legalStatus: string | null; referralDate: string | null;
  place: string | null; release: string | null; exitType: string | null;
  exitProcedure: string | null; exitSource: string | null; fate: string | null; notes: string | null;
  extras?: { header: string; value: string }[]; // أعمدة غير معروفة: تُحفظ في الملاحظات ولا تُهمل
}

export type ExitKind = 'released' | 'transferred' | 'handed_over';

export interface PlannedRecord {
  excelRow: number; legacySerial: string | null; reference: string;
  fullName: string;
  person: {
    idType: string | null; idNumber: string | null; phone: string | null; governorate: string | null;
    district: string | null; subDistrict: string | null; residence: string | null; occupation: string | null; notes: string | null;
  };
  category: string; authority: string; offense: string;
  admissionTs: number; releaseTs: number | null; held: boolean;
  age: number | null; caseRole: string | null; reportNo: string | null; legalStatus: string | null; placeOfDetention: string | null;
  referralTs: number | null; exitKind: ExitKind | null; exitProcedure: string | null; exitSource: string | null;
  notes: string | null; flags: string[];
  nameMissing: boolean; admissionKnown: boolean; incomplete: boolean;
}

export interface PlanSummary {
  total: number; imported: number; held: number; released: number;
  skipped: { excelRow: number; name: string | null; reason: string }[];
  byCategory: Record<string, number>; byLegalStatus: Record<string, number>;
  byExitKind: Record<string, number>; exitUnclassified: number;
  duplicateNames: number; overlaps: number; unknownLegalStatus: string[];
  incomplete: number; duplicateIds: number; missingByField: Record<string, number>;
  warnings: { excelRow: number; name: string | null; notes: string[] }[];
}

export interface ImportPlan { records: PlannedRecord[]; summary: PlanSummary }

// ---------- أدوات ----------
export function norm(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ').trim();
}

// 09:00 UTC = 12:00 ظهراً بتوقيت اليمن، فيبقى اليوم نفسه في أي منطقة زمنية معقولة.
export function dateToTs(iso: string | null): number | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0);
}

const text = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim();
  return s ? s : null;
};
const textNoZero = (v: string | null | undefined): string | null => {
  const s = text(v);
  return s === null || s === '0' ? null : s;
};

// ---------- جدول التحويل (قابل للتعديل) ----------
const CATEGORY_DIRECT: readonly (readonly [string, string])[] = [
  ['البحث الجنائي', 'قيد التحقيق الأولي'],
  ['الجزائية', 'النيابة الجزائية'],
  ['الابتدائية', 'النيابة الابتدائية'],
  ['إدارة الامن', 'إدارات أمن المديريات'],
  ['استخبارات الشرطة', 'استخبارات الشرطة'],
  ['بحث منطقة ظهر أبو طير', 'منطقة ظهر أبو الطير'],
];
const CATEGORY_MAP = new Map(CATEGORY_DIRECT.map(([k, v]) => [norm(k), v]));
export const CATEGORY_NONE = 'غير محدد';

export function mapCategory(deposit: string | null): string {
  const n = norm(deposit);
  if (!n) return CATEGORY_NONE;
  const direct = CATEGORY_MAP.get(n);
  if (direct) return direct;
  if (n.startsWith('نيابه')) return 'نيابات المديريات';
  return (deposit ?? '').trim(); // جهة جديدة: تُنشأ بنفس اسمها بلا تخمين
}

const LEGAL_MAP = new Map<string, string>([
  [norm('رهن التحقيق'), 'على ذمة النيابة'],
  [norm('رهن المحاكمة'), 'على ذمة المحكمة'],
  [norm('محكوم'), 'محكوم'],
]);
const LEGAL_KNOWN = new Set(['رهن جمع الاستدلالات', 'على ذمة النيابة', 'على ذمة المحكمة', 'محكوم'].map(norm));

const KNOWN_ID_TYPES = new Set(['شخصية', 'جواز سفر', 'مدرسية / جامعية', 'بطاقة عائلية', 'بطاقة نقابية/مهنية/وظيفية',
  'رخصة قيادة', 'عسكرية جيش', 'عسكرية شرطة', 'أخرى', 'بدون', 'غيرمبين'].map(norm));

export function classifyExit(raw: string | null): ExitKind | null {
  const n = norm(raw);
  if (!n) return null;
  if (/تسليم/.test(n)) return 'handed_over';
  if (/نقل/.test(n)) return 'transferred';
  if (/اطلاق|افراج|اخلاء/.test(n)) return 'released';
  return null;
}

const EXIT_KEYWORD: Record<ExitKind, string> = { released: 'افراج', transferred: 'نقل', handed_over: 'تسليم' };
export function resolveExitType(kind: ExitKind | null, exitTypes: readonly string[]): string | null {
  if (!kind) return null;
  const kw = EXIT_KEYWORD[kind];
  return exitTypes.find((t) => norm(t).includes(kw)) ?? null;
}

// ---------- المرحلة 1: التخطيط (بلا قاعدة بيانات) ----------
export const NAME_NONE = 'غير محدد';
const FIELD_AR = { name: 'الاسم', admission: 'تاريخ الإيداع', offense: 'التهمة', authority: 'جهة الإيداع' } as const;

function hasAnyData(r: RawRow): boolean {
  const vals = [r.name, r.age, r.idType, r.idNumber, r.phone, r.governorate, r.district, r.subDistrict, r.residence, r.occupation,
    r.offense, r.caseRole, r.reportNo, r.depositAuthority, r.admission, r.legalStatus, r.referralDate, r.place, r.release,
    r.exitType, r.exitProcedure, r.exitSource, r.fate, r.notes];
  return vals.some((v) => text(v) !== null) || !!(r.extras && r.extras.length);
}

function summarize(recs: PlannedRecord[], total: number, skipped: PlanSummary['skipped'], extra: { duplicateNames: number; overlaps: number; unknownLegalStatus: string[]; duplicateIds: number }): PlanSummary {
  const tally = (f: (x: PlannedRecord) => string | null) => {
    const o: Record<string, number> = {};
    for (const x of recs) { const k = f(x); if (k) o[k] = (o[k] ?? 0) + 1; }
    return o;
  };
  const held = recs.filter((x) => x.held).length;
  const missingByField: Record<string, number> = {};
  for (const x of recs) {
    if (x.nameMissing) missingByField[FIELD_AR.name] = (missingByField[FIELD_AR.name] ?? 0) + 1;
    if (!x.admissionKnown) missingByField[FIELD_AR.admission] = (missingByField[FIELD_AR.admission] ?? 0) + 1;
    if (x.flags.some((f) => f.startsWith('التهمة فارغة'))) missingByField[FIELD_AR.offense] = (missingByField[FIELD_AR.offense] ?? 0) + 1;
    if (!x.authority) missingByField[FIELD_AR.authority] = (missingByField[FIELD_AR.authority] ?? 0) + 1;
  }
  return {
    total, imported: recs.length, held, released: recs.length - held, skipped,
    byCategory: tally((x) => x.category), byLegalStatus: tally((x) => x.legalStatus),
    byExitKind: tally((x) => x.exitKind), exitUnclassified: recs.filter((x) => !x.held && !x.exitKind && x.exitProcedure).length,
    duplicateNames: extra.duplicateNames, overlaps: extra.overlaps, unknownLegalStatus: extra.unknownLegalStatus,
    incomplete: recs.filter((x) => x.incomplete).length, duplicateIds: extra.duplicateIds, missingByField,
    warnings: recs.filter((x) => x.flags.length).map((x) => ({ excelRow: x.excelRow, name: x.nameMissing ? null : x.fullName, notes: x.flags })),
  };
}

export function planImport(rows: readonly RawRow[], opts: { now?: number } = {}): ImportPlan {
  const now = opts.now ?? Date.now();
  const limit = now + 86_400_000;
  const placeholderTs = dateToTs(new Date(now).toISOString().slice(0, 10)) ?? now;
  const skipped: PlanSummary['skipped'] = [];
  const recs: PlannedRecord[] = [];
  const unknownLegal = new Set<string>();

  for (const r of rows) {
    // الصف الفارغ تماماً فقط هو ما لا يُستورد؛ أي صف فيه بيانات مقروءة يُستورد.
    if (!hasAnyData(r)) { skipped.push({ excelRow: r.excelRow, name: null, reason: 'صف فارغ: لا توجد فيه بيانات قابلة للقراءة' }); continue; }
    const rawName = text(r.name);
    const name = rawName ?? NAME_NONE;
    const flags: string[] = [];
    const personNotes: string[] = [];
    const periodNotes: string[] = [];

    if (!rawName) flags.push('الاسم غير موجود في الملف — سُجِّل «' + NAME_NONE + '» ويلزم استكماله');

    // التواريخ: صيغ متعددة، وما لا يُقرأ يُحفظ نصه الأصلي ولا يُخمَّن.
    const admRaw = text(r.admission); const admP = parseFlexibleDate(admRaw);
    let adm = admP ? dateToTs(admP.iso) : null;
    if (admP?.ambiguous) flags.push('تاريخ الإيداع ملتبس (' + admRaw + ') — فُسِّر يوم/شهر/سنة');
    const relRaw = text(r.release); const relP = parseFlexibleDate(relRaw);
    let rel = relP ? dateToTs(relP.iso) : null;
    if (relP?.ambiguous) flags.push('تاريخ الخروج ملتبس (' + relRaw + ') — فُسِّر يوم/شهر/سنة');
    if (relRaw && rel === null) flags.push('تاريخ الخروج غير مقروء (النص الأصلي: ' + relRaw + ') — لم يُسجَّل كخروج');
    if (adm !== null && rel !== null && rel < adm) {
      flags.push('تاريخ الخروج (' + relRaw + ') قبل تاريخ الإيداع (' + admRaw + ') — لم يُسجَّل الخروج، يلزم التصحيح');
      rel = null;
    }
    const admissionKnown = adm !== null;
    if (adm === null) {
      flags.push(admRaw
        ? 'تاريخ الإيداع غير مقروء (النص الأصلي: ' + admRaw + ') — وُضع تاريخ مؤقت يلزم تصحيحه'
        : 'تاريخ الإيداع غير موجود في الملف — وُضع تاريخ مؤقت (تاريخ الاستيراد) يلزم تصحيحه');
      adm = rel ?? placeholderTs;
    }
    if (admissionKnown && adm > limit) flags.push('تاريخ الإيداع في المستقبل');
    if (rel !== null && rel > limit) flags.push('تاريخ الخروج في المستقبل');

    const fate = norm(r.fate);
    if (fate === norm('سجين') && rel !== null) flags.push('مصيره «سجين» ولكن له تاريخ خروج');
    if (fate === norm('خروج') && rel === null) flags.push('مصيره «خروج» ولكن بلا تاريخ خروج صالح — سُجِّل محتجزاً، يلزم المراجعة');

    // الهوية
    let idType: string | null = null;
    const rawType = text(r.idType);
    if (rawType) {
      if (KNOWN_ID_TYPES.has(norm(rawType))) idType = rawType;
      else { idType = 'أخرى'; personNotes.push('نوع الهوية الأصلي: ' + rawType); }
    }

    // وضع السجين
    let legal: string | null = null;
    const rawLegal = text(r.legalStatus);
    if (rawLegal) {
      legal = LEGAL_MAP.get(norm(rawLegal)) ?? rawLegal;
      if (!LEGAL_KNOWN.has(norm(legal))) { unknownLegal.add(rawLegal); flags.push('وضع سجين غير معروف: ' + rawLegal); }
    }

    // الخروج
    const kind = classifyExit(r.exitType);
    const rawExitType = text(r.exitType);
    const procedure = text(r.exitProcedure) ?? rawExitType;
    if (rawExitType && text(r.exitProcedure) && norm(rawExitType) !== norm(r.exitProcedure)) {
      periodNotes.push('نوع الخروج الأصلي: ' + rawExitType);
    }
    if (rel !== null && rawExitType && !kind) flags.push('نوع خروج لم يُصنَّف تلقائياً (النص محفوظ في إجراءات الخروج)');
    if (rel === null && (rawExitType || text(r.exitProcedure) || text(r.exitSource))) {
      periodNotes.push('بيانات خروج بلا تاريخ خروج صالح: ' + [rawExitType, text(r.exitProcedure), text(r.exitSource)].filter(Boolean).join(' / '));
    }

    if (text(r.notes)) periodNotes.push(text(r.notes) as string);
    for (const x of r.extras ?? []) periodNotes.push('«' + x.header + '»: ' + x.value);

    const ageRaw = text(r.age); const ageNum = parseAge(ageRaw);
    if (ageRaw && ageNum === null) periodNotes.push('العمر الأصلي: ' + ageRaw);

    const offense = text(r.offense) ?? 'غير مبين';
    if (!text(r.offense)) flags.push('التهمة فارغة في الملف');
    const authority = text(r.depositAuthority) ?? '';
    if (!authority) flags.push('جهة الإيداع غير موجودة في الملف — سُجِّلت الفئة «' + CATEGORY_NONE + '»');

    const incomplete = !rawName || !admissionKnown || !text(r.offense) || !authority;
    recs.push({
      excelRow: r.excelRow, legacySerial: text(r.serial), reference: '', fullName: name,
      person: {
        idType, idNumber: textNoZero(r.idNumber), phone: textNoZero(r.phone), governorate: text(r.governorate),
        district: text(r.district), subDistrict: text(r.subDistrict), residence: text(r.residence), occupation: text(r.occupation),
        notes: personNotes.length ? personNotes.join(' | ') : null,
      },
      category: mapCategory(authority || null), authority, offense,
      admissionTs: adm, releaseTs: rel, held: rel === null, age: ageNum,
      caseRole: text(r.caseRole), reportNo: textNoZero(r.reportNo), legalStatus: legal, placeOfDetention: text(r.place),
      referralTs: (() => { const p = parseFlexibleDate(text(r.referralDate)); return p ? dateToTs(p.iso) : null; })(),
      exitKind: rel !== null ? kind : null,
      exitProcedure: rel !== null ? procedure : null, exitSource: rel !== null ? text(r.exitSource) : null,
      notes: periodNotes.length ? periodNotes.join(' | ') : null, flags,
      nameMissing: !rawName, admissionKnown, incomplete,
    });
    const refDate = text(r.referralDate);
    if (refDate && !parseFlexibleDate(refDate)) { const x = recs[recs.length - 1]; x.flags.push('تاريخ الإحالة غير مقروء (النص الأصلي: ' + refDate + ')'); }
  }

  // الأرقام المرجعية: م الأصلي، وعند تكراره يُضاف /2 و/3 بترتيب تاريخ الإيداع.
  const bySerial = new Map<string, PlannedRecord[]>();
  for (const x of recs) {
    const key = x.legacySerial ?? 'XL-' + x.excelRow;
    const g = bySerial.get(key) ?? []; g.push(x); bySerial.set(key, g);
  }
  for (const [key, g] of bySerial) {
    g.sort((a, b) => a.admissionTs - b.admissionTs || a.excelRow - b.excelRow);
    g.forEach((x, i) => { x.reference = i === 0 ? key : key + '/' + (i + 1); });
  }

  // الأسماء المتطابقة: لا دمج، تنبيه فقط، مع كشف التداخل الزمني (الأسماء الناقصة لا تُقارَن).
  const byName = new Map<string, PlannedRecord[]>();
  for (const x of recs) { if (x.nameMissing) continue; const k = norm(x.fullName); const g = byName.get(k) ?? []; g.push(x); byName.set(k, g); }
  let duplicateNames = 0; let overlaps = 0;
  for (const g of byName.values()) {
    if (g.length < 2) continue;
    duplicateNames++;
    g.sort((a, b) => a.admissionTs - b.admissionTs);
    for (const x of g) {
      const others = g.filter((o) => o !== x).map((o) => o.reference).join('، ');
      x.flags.push('اسم مطابق لسجلات أخرى (' + others + ') — لم يُدمج، يُراجَع يدوياً');
    }
    for (let i = 0; i + 1 < g.length; i++) {
      const a = g[i]; const b = g[i + 1];
      if (!a.admissionKnown || !b.admissionKnown) continue;
      if (a.releaseTs === null || a.releaseTs > b.admissionTs) {
        overlaps++;
        a.flags.push('تداخل زمني مع ' + b.reference); b.flags.push('تداخل زمني مع ' + a.reference);
      }
    }
  }
  // رقم الهوية المتطابق (مع النوع) بين صفوف الملف: تنبيه فقط ولا دمج.
  const byId = new Map<string, PlannedRecord[]>();
  for (const x of recs) {
    if (!x.person.idNumber) continue;
    const k = norm(x.person.idType) + '|' + x.person.idNumber;
    const g = byId.get(k) ?? []; g.push(x); byId.set(k, g);
  }
  let duplicateIds = 0;
  for (const g of byId.values()) {
    if (g.length < 2) continue;
    duplicateIds++;
    for (const x of g) x.flags.push('رقم هوية مطابق لسجلات أخرى (' + g.filter((o) => o !== x).map((o) => o.reference).join('، ') + ') — لم يُدمج');
  }
  for (const x of recs) if (x.flags.length) x.notes = (x.notes ? x.notes + ' | ' : '') + 'تنبيه استيراد: ' + x.flags.join('؛ ');

  return { records: recs, summary: summarize(recs, rows.length, skipped, { duplicateNames, overlaps, unknownLegalStatus: [...unknownLegal], duplicateIds }) };
}

/** يعيد خطة جديدة بعد استبعاد صفوف (مثلاً المطابقة تماماً لسجلات موجودة) مع تسجيل السبب في المتخطى. */
export function excludeRecords(plan: ImportPlan, excelRows: ReadonlySet<number>, reason: string): ImportPlan {
  if (excelRows.size === 0) return plan;
  const kept = plan.records.filter((r) => !excelRows.has(r.excelRow));
  const dropped = plan.records.filter((r) => excelRows.has(r.excelRow));
  const skipped = [...plan.summary.skipped, ...dropped.map((r) => ({ excelRow: r.excelRow, name: r.nameMissing ? null : r.fullName, reason }))];
  const base = summarize(kept, plan.summary.total, skipped, {
    duplicateNames: plan.summary.duplicateNames, overlaps: plan.summary.overlaps,
    unknownLegalStatus: plan.summary.unknownLegalStatus, duplicateIds: plan.summary.duplicateIds,
  });
  return { records: kept, summary: base };
}

// ---------- فحص التكرار مقابل قاعدة البيانات (للقراءة فقط) ----------
export interface ExistingDuplicates {
  exact: { excelRow: number; name: string; existingReference: string }[]; // الاسم + تاريخ الإيداع متطابقان
  sameName: number;                                                       // الاسم وحده متطابق (لا يُعدّ تكراراً مؤكداً)
  sameIdentity: number;                                                   // نوع ورقم الهوية متطابقان
}

export async function findExistingDuplicates(db: CoreDb, plan: ImportPlan): Promise<ExistingDuplicates> {
  const rows = await db.getAllAsync<{ reference_number: string; full_name: string; admission_date: number; id_type: string | null; id_number: string | null }>(
    `SELECT d.reference_number, d.full_name, d.admission_date, p.id_type, p.id_number
       FROM detainees d LEFT JOIN persons p ON p.id = d.person_id`);
  const byName = new Map<string, { ref: string; adm: number }[]>();
  const ids = new Set<string>();
  for (const r of rows) {
    const k = norm(r.full_name); const g = byName.get(k) ?? []; g.push({ ref: r.reference_number, adm: r.admission_date }); byName.set(k, g);
    if (r.id_number) ids.add(norm(r.id_type) + '|' + r.id_number);
  }
  const out: ExistingDuplicates = { exact: [], sameName: 0, sameIdentity: 0 };
  for (const x of plan.records) {
    if (x.person.idNumber && ids.has(norm(x.person.idType) + '|' + x.person.idNumber)) out.sameIdentity++;
    if (x.nameMissing) continue;
    const g = byName.get(norm(x.fullName));
    if (!g) continue;
    const hit = x.admissionKnown ? g.find((e) => e.adm === x.admissionTs) : undefined;
    if (hit) out.exact.push({ excelRow: x.excelRow, name: x.fullName, existingReference: hit.ref });
    else out.sameName++;
  }
  return out;
}

// ---------- المرحلة 2: الكتابة ----------
export interface RunOptions {
  exitTypes: readonly string[];
  now?: number;
  newId?: () => string;
  allowRerun?: boolean;   // قديم: لم يعد له أثر لأن الاستيراد المتكرر مسموح (مع تقرير التكرار)
  blockRerun?: boolean;   // اختياري: يمنع الاستيراد إن سبق استيراد من Excel
}
export interface RunResult {
  persons: number; periods: number; movements: number; categoriesCreated: string[];
  renamedReferences: { from: string; to: string }[];
}

function defaultId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const h = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return h() + h() + '-' + h() + '-4' + h().slice(1) + '-a' + h().slice(1) + '-' + h() + h() + h();
}

export async function runImport(db: CoreDb, userId: string, plan: ImportPlan, opts: RunOptions): Promise<RunResult> {
  const now = opts.now ?? Date.now();
  const nid = opts.newId ?? defaultId;
  const result: RunResult = { persons: 0, periods: 0, movements: 0, categoriesCreated: [], renamedReferences: [] };

  await db.withTransactionAsync(async () => {
    const u = await db.getFirstAsync<{ role: string | null }>('SELECT role FROM users WHERE id = ?', [userId]);
    if (!u || !can(u.role, 'detainees.manage')) throw new Error('FORBIDDEN:detainees.manage');
    if (plan.records.length === 0) throw new Error('IMPORT_EMPTY');
    const records = plan.records.map((r) => ({ ...r })); // نسخة: خطة المستدعي لا تتغير

    if (opts.blockRerun) {
      const prev = await db.getFirstAsync<{ c: number }>('SELECT COUNT(*) AS c FROM detainee_movements WHERE source = ?', [IMPORT_SOURCE]);
      if ((prev?.c ?? 0) > 0) throw new Error('IMPORT_ALREADY_DONE');
    }
    // الأرقام المرجعية الموجودة لا تُسقط الاستيراد: يُعدَّل رقم السجل الجديد فقط (لا يُمس أي سجل قديم) ويُنبَّه عليه.
    const taken = new Set((await db.getAllAsync<{ reference_number: string }>('SELECT reference_number FROM detainees')).map((r) => r.reference_number));
    for (const r of records) {
      let ref = r.reference;
      if (taken.has(ref)) {
        let n = 2; while (taken.has(r.reference + '~' + n)) n++;
        ref = r.reference + '~' + n;
        result.renamedReferences.push({ from: r.reference, to: ref });
        r.notes = (r.notes ? r.notes + ' | ' : '') + 'تنبيه استيراد: الرقم المرجعي ' + r.reference + ' موجود مسبقاً فسُجِّل بالرقم ' + ref;
        r.reference = ref;
      }
      taken.add(ref);
    }

    const cats = new Map<string, string>();
    for (const c of await db.getAllAsync<{ id: string; name: string }>('SELECT id, name FROM detainee_categories')) cats.set(c.name, c.id);
    for (const name of new Set(records.map((r) => r.category))) {
      if (cats.has(name)) continue;
      const id = nid();
      await db.runAsync('INSERT INTO detainee_categories (id, name, created_at) VALUES (?, ?, ?)', [id, name, now]);
      cats.set(name, id); result.categoriesCreated.push(name);
    }

    const stamp = now.toString(36) + '-' + Math.random().toString(36).slice(2, 7); // يميّز كل عملية استيراد
    let seq = 0;
    for (const r of records) {
      const personId = nid(); const detId = nid(); const catId = cats.get(r.category) as string;
      const p = r.person;
      await db.runAsync(
        `INSERT INTO persons (id, full_name, id_type, id_number, phone, governorate, district, sub_district,
           current_residence, occupation, notes, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [personId, r.fullName, p.idType, p.idNumber, p.phone, p.governorate, p.district, p.subDistrict,
          p.residence, p.occupation, p.notes, userId, now, now]);
      await db.runAsync(
        `INSERT INTO detainees (id, person_id, period_no, reference_number, full_name, category_id, admission_date, release_date,
           alleged_offense, detaining_authority, status, age_at_admission, case_role, report_number, legal_status,
           prosecution_referral_date, exit_type, exit_procedure, exit_directive_source, legacy_serial, place_of_detention, notes,
           created_by, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [detId, personId, r.reference, r.fullName, catId, r.admissionTs, r.releaseTs, r.offense, r.authority,
          r.held ? STATUS_HELD : STATUS_RELEASED, r.age, r.caseRole, r.reportNo, r.legalStatus, r.referralTs,
          resolveExitType(r.exitKind, opts.exitTypes), r.exitProcedure, r.exitSource, r.legacySerial, r.placeOfDetention, r.notes,
          userId, now, now]);
      const label = authorityLabel(r.category, r.authority) || null;
      const move = async (type: string, date: number, prev: string | null, next: string | null, reason: string) => {
        await db.runAsync(
          `INSERT INTO detainee_movements (id, movement_number, detainee_id, movement_type, movement_date,
             previous_authority, new_authority, executed_by, reason, source, related_movement_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
          [nid(), 'XL-' + stamp + '-' + (++seq), detId, type, date, prev, next, userId, reason, IMPORT_SOURCE, now]);
        result.movements++;
      };
      await move(MOVE_ADMISSION, r.admissionTs, null, label, IMPORT_REASON);
      if (r.releaseTs !== null) await move(MOVE_RELEASE, r.releaseTs, label, null, r.exitProcedure ?? REASON_RELEASE);
      result.persons++; result.periods++;
    }
  });
  return result;
}
