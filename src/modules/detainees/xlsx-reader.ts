// SECURECASEDESK_DETAINEES_V22_S9 + SECURECASEDESK_EXCEL_FLEX_V1
// قارئ xlsx مرن بلا مكتبات ثقيلة: يكتشف صف العناوين ويطابق الأعمدة بالاسم مهما كان ترتيبها،
// وإن لم يجد عناوين يعود إلى التخطيط القديم (البيانات من الصف 3 والاسم في العمود B).
// هذا الملف نقي (يستقبل دالة قراءة ملفات من الأرشيف)؛ فكّ الضغط في xlsx-zip.ts.
import type { RawRow } from './excel-import';

export type ReadEntry = (path: string) => string | null;
export type FieldKey = Exclude<keyof RawRow, 'excelRow' | 'extras'>;

function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function innerText(xml: string): string {
  let out = '';
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return unescapeXml(out).replace(/\r\n?/g, '\n');
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(tag);
  return m ? m[1] : null;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function dateStyleSet(styles: string | null): Set<number> {
  const out = new Set<number>();
  if (!styles) return out;
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\s[^>]*>/g)) {
    const id = attr(m[0], 'numFmtId'); const code = attr(m[0], 'formatCode');
    if (id !== null && code !== null) custom.set(Number(id), code);
  }
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  let i = 0;
  for (const m of xfs.matchAll(/<xf\s[^>]*?(?:\/>|>)/g)) {
    const id = Number(attr(m[0], 'numFmtId') ?? '0');
    const code = custom.get(id);
    const isDate = BUILTIN_DATE_FMTS.has(id) ||
      (code !== undefined && /[dmy]/i.test(code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '')));
    if (isDate) out.add(i);
    i++;
  }
  return out;
}

function serialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1) return null;
  const ms = Math.round((serial - 25569) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

// ---------- الأوراق ----------
export interface SheetRef { name: string; path: string; hidden: boolean }

export function listSheets(read: ReadEntry): SheetRef[] {
  const wb = read('xl/workbook.xml');
  const rels = read('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) throw new Error('XLSX_INVALID');
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = attr(m[0], 'Id'); const target = attr(m[0], 'Target') ?? '';
    if (id) targets.set(id, target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
  }
  const out: SheetRef[] = [];
  for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
    const rid = attr(m[0], 'r:id') ?? attr(m[0], 'id');
    const path = rid ? targets.get(rid) : undefined;
    if (!path) continue;
    out.push({ name: unescapeXml(attr(m[0], 'name') ?? ''), path, hidden: /hidden/i.test(attr(m[0], 'state') ?? '') });
  }
  if (!out.length) throw new Error('XLSX_NO_SHEET');
  return out;
}

export function firstSheetPath(read: ReadEntry): string {
  return listSheets(read)[0].path;
}

/** يعيد خريطة صف ← (عمود ← نص) للخلايا غير الفارغة. التواريخ تُحوَّل إلى YYYY-MM-DD. */
export function readSheetCells(read: ReadEntry, path?: string): Map<number, Map<number, string>> {
  const sheetXml = read(path ?? firstSheetPath(read));
  if (!sheetXml) throw new Error('XLSX_NO_SHEET');
  const sst: string[] = [];
  const sstXml = read('xl/sharedStrings.xml');
  if (sstXml) for (const m of sstXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) sst.push(innerText(m[1]));
  const dateStyles = dateStyleSet(read('xl/styles.xml'));

  const rows = new Map<number, Map<number, string>>();
  for (const rm of sheetXml.matchAll(/<row\s[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = Number(attr(rm[0], 'r') ?? '0');
    if (!rowNo || !rm[1]) continue;
    const cells = new Map<number, string>();
    for (const cm of rm[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const head = cm[1]; const body = cm[2] ?? '';
      const ref = attr(head, 'r'); if (!ref) continue;
      const t = attr(head, 't'); const s = Number(attr(head, 's') ?? '0');
      let val: string | null = null;
      if (t === 'inlineStr') val = innerText(body);
      else {
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (v !== undefined) {
          if (t === 's') val = sst[Number(v)] ?? null;
          else if (t === 'str' || t === 'e') val = t === 'e' ? null : unescapeXml(v);
          else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
          else if (dateStyles.has(s)) val = serialToIso(Number(v));
          else val = /^-?\d+$/.test(v.trim()) ? v.trim() : String(Number(v)); // الأعداد الصحيحة الطويلة تبقى كما هي
        }
      }
      if (val !== null && val.trim() !== '') cells.set(colIndex(ref), val.trim());
    }
    if (cells.size) rows.set(rowNo, cells);
  }
  return rows;
}

// ---------- مطابقة العناوين ----------
export function normHeader(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[:؛;*()[\]{}/\\_.,،؟?\-–—]+/g, ' ')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

// الترتيب مهم: الأدق أولاً. كل نمط يُطبَّق على العنوان بعد التطبيع.
const RULES: readonly (readonly [FieldKey, RegExp])[] = [
  ['exitSource', /مصدر التوجيه|توجيه.*(خروج|افراج)/],
  ['exitProcedure', /اجراء(ات)? الخروج|سبب الخروج|سبب الافراج/],
  ['exitType', /نوع الخروج|طريقه الخروج|نوع الافراج/],
  ['release', /تاريخ (الخروج|الافراج|الاطلاق|الاخلاء)|^(الخروج|الافراج|release date|exit date)$/],
  ['fate', /مصير/],
  ['referralDate', /تاريخ.*(احاله|النيابه)/],
  ['admission', /تاريخ (الايداع|الدخول|الحجز|الاحتجاز|الاعتقال|الايقاف)|^(الايداع|الدخول|admission date|entry date)$/],
  ['reportNo', /رقم البلاغ|^البلاغ$/],
  ['caseRole', /صفه/],
  ['legalStatus', /وضع السجين|الوضع القانوني|الحاله القانونيه|^الوضع$/],
  ['place', /مكان (الاحتجاز|الحجز|الايداع|السجن)/],
  ['depositAuthority', /جهه (الايداع|الحجز|الاحتجاز|الضبط|التوقيف)|^(الجهه|deposit authority)$/],
  ['idType', /نوع (الهويه|البطاقه|الوثيقه)/],
  ['idNumber', /رقم (الهويه|البطاقه|الوثيقه|الشخصيه)|الرقم الوطني|^(id|id number)$/],
  ['phone', /هاتف|جوال|موبايل|تلفون|telephone|phone|mobile/],
  ['governorate', /^(المحافظه|محافظه|governorate)$/],
  ['district', /^(المديريه|مديريه|district)$/],
  ['subDistrict', /^(العزله|عزله|الناحيه|ناحيه)$/],
  ['residence', /السكن|العنوان|محل الاقامه|مكان الاقامه|^address$/],
  ['occupation', /^(العمل|المهنه|الوظيفه|occupation|job)$/],
  ['offense', /^(القضيه|قضيه|التهمه|تهمه|الجريمه|جريمه|offense|charge)$|نوع القضيه|التهمه المنسوبه/],
  ['age', /^(العمر|السن|age)$/],
  ['notes', /ملاحظ|^notes?$|تعليق/],
  ['name', /^(الاسم|اسم|name|full name)( |$)/],
  ['serial', /^(م|ت|#|no|serial|مسلسل|المسلسل|التسلسل|رقم القيد|الرقم|رقم|رقم المسلسل|رقم السجين)$/],
];
const NAME_EXCLUDE = /ضابط|والد|الاب|الام|ابيه|امه|زوج/;
// أعمدة نعرفها لكنها محسوبة في النظام فلا تُعدّ «بيانات إضافية».
const KNOWN_IGNORED = /عدد ايام الحجز|مده الحجز|ايام الحجز|المده بالايام/;

export const FIELD_LABELS: Record<FieldKey, string> = {
  serial: 'م', name: 'الاسم', age: 'العمر', idType: 'نوع الهوية', idNumber: 'رقم الهوية', phone: 'رقم الهاتف',
  governorate: 'المحافظة', district: 'المديرية', subDistrict: 'العزلة', residence: 'السكن الحالي', occupation: 'العمل',
  offense: 'القضية/التهمة', caseRole: 'صفة السجين في القضية', reportNo: 'رقم البلاغ', depositAuthority: 'جهة الإيداع',
  admission: 'تاريخ الإيداع', legalStatus: 'وضع السجين', referralDate: 'تاريخ الإحالة إلى النيابة', place: 'مكان الاحتجاز',
  release: 'تاريخ الخروج', exitType: 'نوع الخروج', exitProcedure: 'إجراءات الخروج', exitSource: 'مصدر التوجيه بالخروج',
  fate: 'مصير السجين', notes: 'ملاحظة',
};
const ALL_FIELDS = Object.keys(FIELD_LABELS) as FieldKey[];
const KEY_FIELDS: readonly FieldKey[] = ['name', 'offense', 'depositAuthority', 'admission'];

export function matchHeader(header: string): FieldKey | null {
  const h = normHeader(header);
  if (!h) return null;
  for (const [field, re] of RULES) {
    if (!re.test(h)) continue;
    if (field === 'name' && NAME_EXCLUDE.test(h)) continue;
    return field;
  }
  return null;
}

export interface SheetInfo {
  sheetName: string;
  mode: 'header' | 'positional';
  headerRow: number | null;
  mapped: { field: FieldKey; header: string; column: number }[];
  missingFields: FieldKey[];       // حقول النظام التي لا عمود لها في الملف
  missingKeyFields: FieldKey[];    // أهم الحقول الناقصة (الاسم، التهمة، الجهة، تاريخ الإيداع)
  extraHeaders: string[];          // أعمدة غير معروفة تُحفظ في ملاحظات السجل
  rowsRead: number;
  emptyRowsIgnored: number;
}

interface Detection { headerRow: number; byColumn: Map<number, FieldKey>; headers: Map<number, string>; score: number }

function detectHeader(cells: Map<number, Map<number, string>>): Detection | null {
  let best: Detection | null = null;
  const rowNos = [...cells.keys()].sort((a, b) => a - b).slice(0, 15);
  for (const n of rowNos) {
    const r = cells.get(n) as Map<number, string>;
    const byColumn = new Map<number, FieldKey>(); const used = new Set<FieldKey>(); const headers = new Map<number, string>();
    for (const [col, text] of r) {
      headers.set(col, text);
      const f = matchHeader(text);
      if (f && !used.has(f)) { byColumn.set(col, f); used.add(f); }
    }
    const score = used.size;
    if (score >= 3 || (score >= 2 && used.has('name'))) {
      if (!best || score > best.score) best = { headerRow: n, byColumn, headers, score };
    }
  }
  return best;
}

const POSITIONAL: readonly FieldKey[] = [
  'serial', 'name', 'age', 'idType', 'idNumber', 'phone', 'governorate', 'district', 'subDistrict', 'residence', 'occupation', 'offense',
  'caseRole', 'reportNo', 'depositAuthority', 'admission', 'legalStatus', 'referralDate', 'place', 'release', 'exitType',
  'exitProcedure', 'exitSource', 'fate', 'notes',
];

function emptyRaw(excelRow: number): RawRow {
  const r = { excelRow } as Record<string, unknown>;
  for (const f of ALL_FIELDS) r[f] = null;
  return r as unknown as RawRow;
}

/** صف له قيمة مفيدة غير رقم المسلسل وحده؟ */
function hasMeaning(r: RawRow): boolean {
  for (const f of ALL_FIELDS) if (f !== 'serial' && r[f] !== null) return true;
  return !!(r.extras && r.extras.length);
}

export function extractSheet(cells: Map<number, Map<number, string>>, sheetName = ''): { rows: RawRow[]; info: SheetInfo } {
  const det = detectHeader(cells);
  const rows: RawRow[] = []; let empty = 0;
  const mapped: SheetInfo['mapped'] = [];
  const extraHeaders: string[] = [];
  let byColumn: Map<number, FieldKey>; let headers = new Map<number, string>(); let from: number;

  if (det) {
    byColumn = det.byColumn; headers = det.headers; from = det.headerRow + 1;
    for (const [col, f] of byColumn) mapped.push({ field: f, header: (det.headers.get(col) ?? '').trim(), column: col });
    for (const [col, text] of det.headers) if (!byColumn.has(col) && !KNOWN_IGNORED.test(normHeader(text))) extraHeaders.push(text);
  } else {
    byColumn = new Map(POSITIONAL.map((f, i) => [i, f] as const)); from = 3;
    for (const [col, f] of byColumn) mapped.push({ field: f, header: '', column: col });
  }

  const nums = [...cells.keys()].filter((n) => n >= from).sort((a, b) => a - b);
  for (const n of nums) {
    const cr = cells.get(n) as Map<number, string>;
    const r = emptyRaw(n); const extras: { header: string; value: string }[] = [];
    let repeatedHeader = 0;
    for (const [col, value] of cr) {
      const f = byColumn.get(col);
      if (f) {
        r[f] = value;
        if (det && matchHeader(value) === f) repeatedHeader++;
      } else if (det) {
        const header = (headers.get(col) ?? '').trim();
        if (header && KNOWN_IGNORED.test(normHeader(header))) continue;
        extras.push({ header: header || 'عمود ' + (col + 1), value });
      }
    }
    if (det && repeatedHeader >= 3) { empty++; continue; }            // صف عناوين مكرر
    if (extras.length) r.extras = extras;
    if (!hasMeaning(r)) { empty++; continue; }                        // لا شيء يُستورد
    rows.push(r);
  }

  const mappedSet = new Set(mapped.map((m) => m.field));
  const missingFields = ALL_FIELDS.filter((f) => !mappedSet.has(f));
  return {
    rows,
    info: {
      sheetName, mode: det ? 'header' : 'positional', headerRow: det ? det.headerRow : null, mapped,
      missingFields, missingKeyFields: KEY_FIELDS.filter((f) => !mappedSet.has(f)),
      extraHeaders, rowsRead: rows.length, emptyRowsIgnored: empty,
    },
  };
}

/** يقارن الأوراق ويختار الأنسب (أعلى تطابق عناوين، ثم أكثر صفوفاً). */
export function parseXlsxWorkbook(read: ReadEntry): { rows: RawRow[]; info: SheetInfo } {
  const sheets = listSheets(read);
  const visible = sheets.filter((s) => !s.hidden);
  const candidates = visible.length ? visible : sheets;
  let best: { rows: RawRow[]; info: SheetInfo } | null = null;
  let bestScore = -1;
  let firstReadable: SheetRef | null = null;
  for (const s of candidates) {
    if (!read(s.path)) continue;
    firstReadable = firstReadable ?? s;
    const res = extractSheet(readSheetCells(read, s.path), s.name);
    const score = (res.info.mode === 'header' ? 1_000_000 + res.info.mapped.length * 1000 : 0) + res.rows.length;
    if (score > bestScore && (res.rows.length > 0 || best === null)) { best = res; bestScore = score; }
  }
  if (!best || !firstReadable) throw new Error('XLSX_NO_SHEET');
  return best;
}

export function parseXlsxRows(read: ReadEntry): RawRow[] {
  return parseXlsxWorkbook(read).rows;
}

/** للتوافق مع الاختبارات القديمة: التخطيط الموضعي القديم لصفوف خلايا جاهزة. */
export function rowsToRaw(cells: Map<number, Map<number, string>>): RawRow[] {
  return extractSheet(cells).rows;
}
