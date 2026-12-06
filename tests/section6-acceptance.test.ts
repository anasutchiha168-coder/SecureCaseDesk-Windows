// SECURECASEDESK_SECTION6_ACCEPTANCE — القسم السادس: اختبارات القبول الفعلية (قاعدة SQLite حقيقية، ملفات xlsx حقيقية البنية).
// لا بيانات تجريبية في التطبيق: الاختبار يبني قاعدة مؤقتة ويقرأ المخطط الحقيقي من src/database/db.ts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NodeDb } from './helpers/node-env';
import { initPersonsSchema } from '../src/database/persons-schema';
import { initAuditSchema } from '../src/database/audit-schema';
import { initSyncSchema } from '../src/database/sync-schema';
import * as core from '../src/modules/detainees/detainees-core';
import { parseXlsxWorkbook, type ReadEntry } from '../src/modules/detainees/xlsx-reader';
import { planImport, runImport, dateToTs, type ImportPlan } from '../src/modules/detainees/excel-import';
import { loadRegisterRows, buildFullRegister } from '../src/modules/detainees/register-data';
import { renderFullRegisterHtml } from '../src/modules/detainees/register-html';

const NOW = new Date(2026, 10, 25, 12, 0, 0).getTime();
const EXIT_TYPES = ['تم الافراج عنه', 'تم نقله على القضاء الى سجن اخر', 'تم تسليمه لجهات أخرى'];
const PENDING = 'رهن الإجراءات';

function baseSchemaBlocks(): string[] {
  const src = readFileSync(join(process.cwd(), 'src/database/db.ts'), 'utf8');
  const start = src.indexOf('export async function initDatabase()');
  const end = src.indexOf('await initCaseHistorySchema(database);');
  assert.ok(start > 0 && end > start, 'cannot locate the base schema block in db.ts');
  return [...src.slice(start, end).matchAll(/execAsync\(`([\s\S]*?)`\)/g)].map((m) => m[1]);
}

async function setup(file?: string) {
  const db = new NodeDb();
  if (file) db.raw = new DatabaseSync(file);
  db.raw.exec('PRAGMA foreign_keys = ON;');
  for (const b of baseSchemaBlocks()) db.raw.exec(b);
  db.raw.exec(`INSERT INTO users (id, username, password_hash, role, created_at, is_active) VALUES
    ('u1','admin','x','admin',1,1), ('u2','viewer1','x','viewer',1,1), ('u3','officer-khaled','x','investigator',1,1)`);
  // نفس عبارة db.ts التي تضيف فئة «رهن الإجراءات» (إضافة فقط، لا تتكرر)
  const addPending = () => db.raw.prepare(
    'INSERT INTO detainee_categories (id, name, is_active, created_at) SELECT ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM detainee_categories WHERE name = ?)'
  ).run('cat-pending-' + Math.random().toString(36).slice(2), PENDING, 1, PENDING);
  addPending(); addPending();
  await initPersonsSchema(db as never);
  await initAuditSchema(db as never);
  await initSyncSchema(db as never);
  return db;
}
const count = (db: NodeDb, sql: string, ...p: unknown[]) => (db.raw.prepare(sql).get(...(p as never[])) as { c: number }).c;
const one = (db: NodeDb, sql: string, ...p: unknown[]) => db.raw.prepare(sql).get(...(p as never[])) as Record<string, unknown>;

// ---------- بنّاء ملف xlsx (بنية حقيقية: workbook + rels + sharedStrings-free inlineStr + styles) ----------
type Cell = string | number | null;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const colName = (i: number) => String.fromCharCode(65 + i);
function xlsx(rows: Cell[][], dateStyleCols: number[] = []): ReadEntry {
  const sheet = '<worksheet><sheetData>' + rows.map((r, ri) =>
    `<row r="${ri + 1}">` + r.map((v, ci) => {
      if (v === null || v === '') return '';
      const ref = colName(ci) + (ri + 1);
      if (typeof v === 'number') return `<c r="${ref}"${dateStyleCols.includes(ci) && ri > 0 ? ' s="1"' : ''}><v>${v}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
    }).join('') + '</row>').join('') + '</sheetData></worksheet>';
  const files: Record<string, string> = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="s1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': sheet,
  };
  return (p) => files[p] ?? null;
}
const parse = (rows: Cell[][], dateCols: number[] = []) => parseXlsxWorkbook(xlsx(rows, dateCols));
const planOf = (rows: Cell[][], dateCols: number[] = []) => {
  const { rows: raw, info } = parse(rows, dateCols);
  return { info, raw, plan: planImport(raw, { now: NOW }) };
};
const run = (db: NodeDb, plan: ImportPlan, user = 'u1') => runImport(db as never, user, plan, { exitTypes: EXIT_TYPES, now: NOW });
const N_DETAINEES = (db: NodeDb) => count(db, 'SELECT COUNT(*) AS c FROM detainees');
const N_PERSONS = (db: NodeDb) => count(db, 'SELECT COUNT(*) AS c FROM persons');

const FULL_HEADERS = ['م', 'الاسم', 'العمر', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع', 'وضع السجين', 'ملاحظة'];

// =====================================================================================
describe('القسم 6 — اختبارات المحتجزين', () => {
  test('إضافة محتجز بفئة «رهن الإجراءات» وتسجيل الضابط الذي قام بالتوقيف وتعديله وظهوره في التفاصيل', async () => {
    const db = await setup();
    assert.equal(count(db, 'SELECT COUNT(*) AS c FROM detainee_categories WHERE name = ?', PENDING), 1, 'الفئة تُضاف مرة واحدة فقط');
    const cat = one(db, 'SELECT id FROM detainee_categories WHERE name = ?', PENDING).id as string;
    const adm = new Date(2026, 10, 1).getTime();
    const r = await core.createDetention(db as never, 'u1', {
      fullName: 'محتجز رهن', referenceNumber: 'R-900', allegedOffense: 'تهمة تجريبية', categoryId: cat,
      detainingAuthority: 'البحث الجنائي', admissionDate: adm, period: { arresting_officer_name: '  ضابط يدوي  ' },
    } as never, { now: NOW });
    let d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.category_id, cat);
    assert.equal(d.arresting_officer_name, 'ضابط يدوي');
    assert.equal(d.officer_id, null, 'الضابط الموقِف غير الضابط المسؤول');

    await core.updatePeriod(db as never, 'u1', r.detaineeId, { arresting_officer_id: 'u3' } as never, { now: NOW + 1000 });
    const det = await core.getPersonWithPeriods(db as never, 'u1', r.personId);
    assert.equal(det.periods.length, 1);
    assert.equal(det.periods[0].arresting_officer_name, 'officer-khaled', 'يظهر الاسم الجديد في التفاصيل بعد التعديل');
    d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, 'u3');

    // التقرير يجلب الفئة والضابط
    const rows = await loadRegisterRows(db as never, NOW);
    const mine = rows.find((x) => x.reference === 'R-900');
    assert.ok(mine);
    assert.equal(mine.category, PENDING);
    assert.equal(mine.arrestingOfficer, 'officer-khaled');
  });

  test('مشاهد لا يعدّل بيانات المحتجز', async () => {
    const db = await setup();
    const cat = one(db, 'SELECT id FROM detainee_categories WHERE name = ?', PENDING).id as string;
    const r = await core.createDetention(db as never, 'u1', {
      fullName: 'اسم', referenceNumber: 'R-1', allegedOffense: 'ت', categoryId: cat, detainingAuthority: 'ج', admissionDate: NOW - 86_400_000,
    } as never, { now: NOW });
    await assert.rejects(core.updatePeriod(db as never, 'u2', r.detaineeId, { arresting_officer_name: 'x' } as never, { now: NOW }));
    assert.equal(one(db, 'SELECT arresting_officer_name AS n FROM detainees WHERE id = ?', r.detaineeId).n, null);
  });
});

// =====================================================================================
describe('القسم 6 — PDF المحتجزين: الحاليون والمفرج عنهم معاً', () => {
  test('الكشف الكامل يضم القسمين ويعرض كل الأعمدة المطلوبة', async () => {
    const db = await setup();
    const cat = one(db, 'SELECT id FROM detainee_categories WHERE name = ?', PENDING).id as string;
    // محتجز حالياً (إنشاء مباشر)
    await core.createDetention(db as never, 'u1', {
      fullName: 'محتجز حالي', referenceNumber: 'H-1', allegedOffense: 'سرقة', categoryId: cat, detainingAuthority: 'البحث الجنائي',
      admissionDate: new Date(2026, 10, 20).getTime(), period: { arresting_officer_name: 'الضابط س', legal_status: 'رهن جمع الاستدلالات' },
    } as never, { now: NOW });
    // مفرج عنهم (استيراد صف بتاريخ خروج)
    const { plan } = planOf([
      ['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع', 'تاريخ الخروج', 'نوع الخروج'],
      ['مفرج عنه أول', 'اعتداء', 'الجزائية', '2026-11-01', '2026-11-10', 'تم الافراج عنه'],
      ['مفرج عنه ثان', 'نصب', 'الابتدائية', '2026-10-01', '2026-10-15', 'تم الافراج عنه'],
    ]);
    await run(db, plan);

    const all = await loadRegisterRows(db as never, NOW);
    assert.equal(all.length, 3, 'الاستعلام يجلب كل الحالات');
    const full = buildFullRegister(all, NOW);
    assert.equal(full.held.length, 1);
    assert.equal(full.released.length, 2, 'المفرج عنهم لا يُستبعدون');
    const html = renderFullRegisterHtml(full);
    for (const s of ['محتجز حالي', 'مفرج عنه أول', 'مفرج عنه ثان', 'الضابط س', 'H-1', PENDING,
      'رقم القيد', 'الفئة', 'التهمة', 'جهة الإيداع', 'تاريخ الإيداع', 'الحالة القانونية', 'تاريخ الإفراج', 'الضابط الذي قام بالتوقيف']) {
      assert.ok(html.includes(s), 'الـHTML لا يحتوي: ' + s);
    }
  });

  test('لا يوجد مفرج عنهم: القسم الثاني يبقى ظاهراً، ولا يوجد محتجزون: القسم الأول يبقى ظاهراً', async () => {
    const db = await setup();
    const e = renderFullRegisterHtml(buildFullRegister(await loadRegisterRows(db as never, NOW), NOW));
    assert.ok(e.includes('القسم الأول: المحتجزون حالياً') && e.includes('لا يوجد محتجزون حالياً'));
    assert.ok(e.includes('القسم الثاني: المفرج عنهم') && e.includes('لا توجد سجلات مفرج عنهم'));
  });
});

// =====================================================================================
describe('القسم 6 — اختبارات Excel (ملفات xlsx حقيقية البنية)', () => {
  test('1) ملف مكتمل: كل الصفوف تُستورد ولا تنبيهات للحقول الأساسية', async () => {
    const db = await setup();
    const { info, plan } = planOf([
      FULL_HEADERS,
      ['1', 'أحمد علي', '30', 'سرقة', 'الجزائية', '2026-11-01', 'على ذمة النيابة', ''],
      ['2', 'محمد حسن', '41', 'اعتداء', 'الابتدائية', '2026-11-02', 'رهن جمع الاستدلالات', ''],
      ['3', 'خالد سعيد', '25', 'نصب', 'البحث الجنائي', '2026-11-03', 'محكوم', 'ملاحظة'],
    ]);
    assert.equal(info.missingKeyFields.length, 0);
    assert.equal(plan.summary.imported, 3);
    assert.equal(plan.summary.skipped.length, 0);
    const res = await run(db, plan);
    assert.equal(res.periods, 3);
    assert.equal(N_DETAINEES(db), 3);
  });

  test('2) ملف ينقصه عمود: يُستورد، والناقص «غير محدد» مع تنبيه، بلا اختلاق', async () => {
    const db = await setup();
    const { info, plan } = planOf([
      ['الاسم', 'القضية', 'تاريخ الإيداع'],            // لا جهة إيداع
      ['سالم ناصر', 'سرقة', '2026-11-05'],
      ['فهد يحيى', 'اعتداء', '2026-11-06'],
    ]);
    assert.ok(info.missingKeyFields.includes('depositAuthority'));
    assert.equal(plan.summary.imported, 2);
    assert.equal(plan.summary.skipped.length, 0);
    assert.ok(plan.summary.incomplete >= 2, 'تنبيه النقص يُحصى');
    await run(db, plan);
    assert.equal(N_DETAINEES(db), 2);
    assert.ok(plan.records.every((r) => r.category === 'غير محدد'), 'الفئة الناقصة تُسجَّل «غير محدد»');
    assert.ok(plan.records.every((r) => r.flags.some((f) => f.includes('جهة الإيداع'))), 'تنبيه النقص على كل سجل');
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM detainee_categories WHERE name = 'غير محدد'"), 1, 'فئة «غير محدد» أُنشئت مرة واحدة');
  });

  test('3) خلايا فارغة: لا يُسقط صف بسبب حقل ناقص، والصف الفارغ تماماً فقط يُتجاوز', async () => {
    const db = await setup();
    const { plan } = planOf([
      FULL_HEADERS,
      ['1', 'اسم كامل', '30', 'سرقة', 'الجزائية', '2026-11-01', 'محكوم', ''],
      ['2', 'اسم بلا تهمة', '', '', 'الابتدائية', '2026-11-02', '', ''],
      ['3', '', '22', 'تهمة بلا اسم', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],                // فارغ تماماً
      ['5', 'اسم فقط', '', '', '', '', '', ''],
    ]);
    assert.equal(plan.summary.imported, 4, 'كل صف فيه بيانات مقروءة يُستورد');
    await run(db, plan);
    assert.equal(N_DETAINEES(db), 4);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM persons WHERE full_name = 'غير محدد'"), 1, 'اسم مفقود => «غير محدد» لا اسم مخترع');
  });

  test('4) ترتيب أعمدة مختلف: المطابقة بالأسماء لا بالمواضع', async () => {
    const { info, rows: raw } = parse([
      ['تاريخ الإيداع', 'القضية', 'الاسم', 'جهة الإيداع', 'عمود لا نعرفه'],
      ['2026-11-07', 'تهمة-أ', 'شخص-أ', 'الجزائية', 'قيمة-إضافية-1'],
      ['2026-11-08', 'تهمة-ب', 'شخص-ب', 'الابتدائية', 'قيمة-إضافية-2'],
    ]);
    assert.equal(info.mode, 'header');
    assert.equal(raw[0].name, 'شخص-أ');
    assert.equal(raw[0].offense, 'تهمة-أ');
    assert.equal(raw[1].name, 'شخص-ب');
    assert.equal(raw[1].depositAuthority, 'الابتدائية');
    assert.deepEqual(info.extraHeaders, ['عمود لا نعرفه'], 'العمود الإضافي يُرصد ولا يُهمل');
    assert.equal(raw[0].extras?.[0].value, 'قيمة-إضافية-1');
  });

  test('5) قيم غير معروفة: تُحفظ كما هي ولا تُخمَّن، وتُعرض في التقرير', async () => {
    const db = await setup();
    const { plan, raw } = planOf([
      ['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع', 'وضع السجين', 'ملاحظة', 'عمود إضافي'],
      ['شخص مجهول الوضع', 'تهمة', 'جهة غير معروفة للنظام', '2026-11-09', 'وضع غريب جداً', 'ملاحظة أصلية', 'بيان إضافي مهم'],
    ]);
    assert.ok(plan.summary.unknownLegalStatus.includes('وضع غريب جداً'));
    assert.equal(plan.summary.imported, 1);
    await run(db, plan);
    const d = one(db, 'SELECT * FROM detainees LIMIT 1');
    assert.equal(d.legal_status, 'وضع غريب جداً', 'القيمة تُحفظ كما هي');
    assert.ok(JSON.stringify(plan.records).includes('بيان إضافي مهم'), 'بيانات العمود الإضافي محفوظة في الملاحظات');
    assert.ok(raw.length === 1);
  });

  test('6) تواريخ بصيغ مختلفة: تُقرأ، وغير المقروء يُحفظ نصه ولا يُخترع له تاريخ', async () => {
    const db = await setup();
    const { plan } = planOf([
      ['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع'],
      ['ص1', 'ت', 'الجزائية', '2026-11-25'],
      ['ص2', 'ت', 'الجزائية', '25/11/2026'],
      ['ص3', 'ت', 'الجزائية', '2026/11/25'],
      ['ص4', 'ت', 'الجزائية', '25-11-2026'],
      ['ص5', 'ت', 'الجزائية', 'تاريخ مكتوب بالحروف'],
    ]);
    const want = dateToTs('2026-11-25');
    const byName = (n: string) => plan.records.find((r) => r.fullName === n)!;
    for (const n of ['ص1', 'ص2', 'ص3', 'ص4']) {
      assert.equal(byName(n).admissionTs, want, n + ' يجب أن يُقرأ 25/11/2026');
      assert.equal(byName(n).admissionKnown, true);
    }
    const bad = byName('ص5');
    assert.equal(bad.admissionKnown, false, 'لا تخمين لتاريخ غير مقروء');
    assert.ok(bad.flags.some((f) => f.includes('تاريخ الإيداع')), 'تنبيه واضح');
    assert.ok(bad.flags.some((f) => f.includes('تاريخ مكتوب بالحروف')), 'النص الأصلي محفوظ في التنبيه');
    await run(db, plan);
    assert.equal(N_DETAINEES(db), 5, 'لا يضيع أي صف');
  });

  test('7) تاريخ خلية Excel الرقمي (serial) يُقرأ تاريخاً', () => {
    const { rows: raw } = parse([['الاسم', 'القضية', 'تاريخ الإيداع'], ['س', 'ت', 46023]], [2]);
    assert.equal(raw[0].admission, '2026-01-01');
  });

  test('8) ملف تالف: يُرفض بسبب واضح (لا رسالة عامة)', () => {
    assert.throws(() => parseXlsxWorkbook(() => null), /XLSX_/);
    const noSheet: ReadEntry = (p) => (p === 'xl/workbook.xml' ? '<workbook><sheets/></workbook>' : null);
    assert.throws(() => parseXlsxWorkbook(noSheet), /XLSX_/);
  });

  test('9) سلامة البيانات: لا حذف لسجلات سابقة، لا دمج بتشابه الأسماء، تكرار الأسماء يُبلَّغ عنه', async () => {
    const db = await setup();
    const cat = one(db, 'SELECT id FROM detainee_categories WHERE name = ?', PENDING).id as string;
    await core.createDetention(db as never, 'u1', {
      fullName: 'أحمد علي', referenceNumber: 'OLD-1', allegedOffense: 'قديمة', categoryId: cat, detainingAuthority: 'ج', admissionDate: NOW - 5 * 86_400_000,
    } as never, { now: NOW });
    const before = { p: N_PERSONS(db), d: N_DETAINEES(db) };
    const { plan } = planOf([
      ['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع'],
      ['أحمد علي', 'سرقة', 'الجزائية', '2026-11-20'],
      ['أحمد علي', 'اعتداء', 'الابتدائية', '2026-11-21'],
    ]);
    assert.ok(plan.summary.duplicateNames >= 1, 'تقرير التكرارات المحتملة');
    await run(db, plan);
    assert.equal(N_PERSONS(db), before.p + 2, 'لا دمج للأشخاص بتشابه الاسم');
    assert.equal(N_DETAINEES(db), before.d + 2);
    assert.equal(count(db, "SELECT COUNT(*) AS c FROM detainees WHERE reference_number = 'OLD-1'"), 1, 'السجل القديم باقٍ');
  });

  test('10) المعاملة: مستخدم بلا صلاحية => لا يُكتب شيء إطلاقاً', async () => {
    const db = await setup();
    const { plan } = planOf([['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع'], ['س', 'ت', 'الجزائية', '2026-11-20']]);
    await assert.rejects(run(db, plan, 'u2'), /FORBIDDEN/);
    assert.equal(N_PERSONS(db), 0);
    assert.equal(N_DETAINEES(db), 0);
  });
});

// =====================================================================================
describe('القسم 6 — الاستمرار بعد إغلاق البرنامج وإعادة فتحه', () => {
  test('ما يُحفظ (استيراد + محتجز رهن الإجراءات + ضابط التوقيف) يبقى بعد إغلاق القاعدة وإعادة فتحها', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scd-s6-'));
    const file = join(dir, 'persist.db');
    try {
      const db = await setup(file);
      const cat = one(db, 'SELECT id FROM detainee_categories WHERE name = ?', PENDING).id as string;
      await core.createDetention(db as never, 'u1', {
        fullName: 'باقٍ', referenceNumber: 'P-1', allegedOffense: 'ت', categoryId: cat, detainingAuthority: 'ج',
        admissionDate: NOW - 86_400_000, period: { arresting_officer_name: 'ضابط دائم' },
      } as never, { now: NOW });
      const { plan } = planOf([['الاسم', 'القضية', 'جهة الإيداع', 'تاريخ الإيداع'], ['مستورد', 'ت', 'الجزائية', '2026-11-20']]);
      await run(db, plan);
      db.raw.close();

      const re = new DatabaseSync(file);
      const c = (sql: string) => (re.prepare(sql).get() as { c: number }).c;
      assert.equal(c('SELECT COUNT(*) AS c FROM detainees'), 2);
      assert.equal(c("SELECT COUNT(*) AS c FROM detainees WHERE arresting_officer_name = 'ضابط دائم'"), 1);
      assert.equal(c(`SELECT COUNT(*) AS c FROM detainee_categories WHERE name = '${PENDING}'`), 1);
      re.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
