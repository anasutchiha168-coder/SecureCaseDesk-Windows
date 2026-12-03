#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════════════
#  SecureCaseDesk — قالب البرقية / المذكرة الرسمي (محاكاة النموذج المرجعي)
#  يُشغَّل من جذر المشروع:   bash install_doc_template.sh
#  5 مراحل، وبعد كل مرحلة اختبار؛ عند أي فشل يتراجع تلقائياً إلى النسخة الأصلية.
#  تغيير قاعدة البيانات: عمود واحد اختياري (memos.doc_meta) فقط، بلا مساس بالسجلات القديمة.
# ════════════════════════════════════════════════════════════════════════════
set -uo pipefail
cd "${1:-.}" || exit 1
TSX="${TSX:-npx tsx}"
G='\033[1;32m'; R='\033[1;31m'; Y='\033[1;33m'; N='\033[0m'

[ -f package.json ] && grep -q '"name": "securecasedesk"' package.json || { printf "${R}✗ شغّل السكربت من جذر مشروع SecureCaseDesk.${N}\n"; exit 1; }
[ -f src/modules/memos/memo-document.ts ] || { printf "${R}✗ ملف قالب المذكرة غير موجود.${N}\n"; exit 1; }
if grep -q SECURECASEDESK_DOC_TEMPLATE src/modules/memos/memo-document.ts; then printf "${Y}القالب الجديد مثبَّت مسبقاً. لا شيء لفعله.${N}\n"; exit 0; fi

BK=".backup-doc-template-$(date +%Y%m%d-%H%M%S)"
MODIFIED=("src/constants/identity.ts" "src/database/db.ts" "src/database/audit-schema.ts" "tests/export-formats.test.ts" "src/services/memos.service.ts" "src/services/memo-export.service.ts" "src/app/(tabs)/memos.tsx" "package.json" "src/modules/memos/memo-document.ts" "tests/memo-layout.test.ts")
NEWFILES=("src/modules/memos/memo-meta.ts" "src/database/memos-doc-schema.ts" "tests/memo-doc-schema.test.ts" "tests/memo-template.test.ts")
mkdir -p "$BK"
for f in "${MODIFIED[@]}"; do [ -f "$f" ] || { printf "${R}✗ ملف مفقود: $f${N}\n"; exit 1; }; mkdir -p "$BK/$(dirname "$f")"; cp "$f" "$BK/$f"; done

rollback() {
  for f in "${MODIFIED[@]}"; do [ -f "$BK/$f" ] && cp "$BK/$f" "$f"; done
  for f in "${NEWFILES[@]}"; do rm -f "$f"; done
  printf "${Y}↩ تم التراجع إلى النسخة الأصلية (النسخة الاحتياطية في $BK).${N}\n"
}
die() { printf "${R}✗ $1${N}\n"; rollback; exit 1; }
ok()  { printf "${G}✓ $1${N}\n"; }
step(){ printf "\n${Y}══ $1 ══${N}\n"; }
run_tests() { $TSX --tsconfig tests/tsconfig.json --test "$@" 2>&1 | tee "$BK/last-test.log" | grep -E "^# (tests|pass|fail)|^not ok|^    not ok" | grep -v "# TODO" ; grep -q "^# fail 0" "$BK/last-test.log"; }
apply_patch() { git apply --whitespace=nowarn "$1" 2>"$BK/apply.err" || { cat "$BK/apply.err"; return 1; }; }

# خط أساس أخطاء TypeScript قبل أي تعديل (للمقارنة لاحقاً)
TSC_BASE=-1
if [ -d node_modules/typescript ]; then
  printf "فحص TypeScript الأساسي (قد يستغرق دقيقة)...\n"
  TSC_BASE=$(npx tsc --noEmit 2>&1 | grep -c "error TS"); printf "أخطاء TypeScript قبل التعديل: $TSC_BASE\n"
else printf "${Y}تنبيه: node_modules غير موجودة — سيُتخطى فحص tsc. شغّل npm ci أولاً إن أردته.${N}\n"; fi

# ───────────────────────── المرحلة 1: الهوية والبيانات ─────────────────────────
step "المرحلة 1/5: الهوية الرسمية + عمود doc_meta"
mkdir -p "src/modules/memos"
cat > "src/modules/memos/memo-meta.ts" <<'__SCD_FILE_A0__'
// SECURECASEDESK_DOC_TEMPLATE
// بيانات المستند الرسمي (برقية / مذكرة) المخزَّنة في عمود memos.doc_meta (JSON).
// دالة صرفة بلا React Native ولا قاعدة بيانات، فتُختبر في Node وتُستخدم في الطباعة والمعاينة والنموذج.
// السجلات القديمة (doc_meta فارغ) تُعامل كمذكرة بإعدادات افتراضية دون أي تعديل على بياناتها.

import { Identity } from '../../constants/identity';

export type DocKind = 'cable' | 'memo';

export const DOC_KINDS: readonly { key: DocKind; label: string }[] = [
  { key: 'cable', label: 'برقية' },
  { key: 'memo', label: 'مذكرة' },
];

export const docKindLabel = (k: DocKind): string => (k === 'cable' ? 'برقية' : 'مذكرة');

export const DEFAULT_CLOSING: Record<DocKind, string> = {
  cable: 'مرسل للتنفيذ.',
  memo: 'وتقبلوا خالص تحياتنا ،،،',
};

export interface DocSignatory { title: string; name: string }

export interface MemoMeta {
  kind: DocKind;
  from: string;          // من
  cc: string[];          // مكرر (كل جهة في سطر)
  copyTo: string[];      // الجهات التي ترسل إليها نسخة
  secrecy: string;       // درجة السرية
  reference: string;     // المرجع
  closing: string;       // العبارة الختامية
  signatories: DocSignatory[]; // حتى توقيعين: الأول يمين الصفحة والثاني يسارها
  tracking: boolean;     // جدول تتبع الإرسال والاستلام
}

export const MAX_SIGNATORIES = 2;
const MAX_LIST = 12;
const MAX_LEN = 300;

export const defaultSignatory = (): DocSignatory => ({ title: Identity.memoDirectorTitle, name: Identity.memoDirectorName });

export function defaultMeta(kind: DocKind = 'memo'): MemoMeta {
  return {
    kind, from: '', cc: [], copyTo: [], secrecy: '', reference: '',
    closing: DEFAULT_CLOSING[kind],
    signatories: [defaultSignatory()],
    tracking: kind === 'cable',
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_LEN) : '');
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).map(str).filter(Boolean).slice(0, MAX_LIST);

// يقرأ doc_meta بأمان: أي خلل في JSON أو نوع غير معروف يعود إلى الافتراضي، ولا يرمي أبداً.
export function parseMemoMeta(raw: string | null | undefined): MemoMeta {
  if (!raw) return defaultMeta('memo');
  let o: unknown;
  try { o = JSON.parse(raw); } catch { return defaultMeta('memo'); }
  if (!o || typeof o !== 'object') return defaultMeta('memo');
  const r = o as Record<string, unknown>;
  const kind: DocKind = r.kind === 'cable' ? 'cable' : 'memo';
  const d = defaultMeta(kind);
  const sigs = (Array.isArray(r.signatories) ? r.signatories : [])
    .map((x) => {
      const q = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
      return { title: str(q.title), name: str(q.name) };
    })
    .filter((x) => x.title || x.name)
    .slice(0, MAX_SIGNATORIES);
  return {
    kind,
    from: str(r.from),
    cc: list(r.cc),
    copyTo: list(r.copyTo),
    secrecy: str(r.secrecy),
    reference: str(r.reference),
    closing: typeof r.closing === 'string' ? str(r.closing) : d.closing,
    signatories: Array.isArray(r.signatories) ? sigs : d.signatories,
    tracking: typeof r.tracking === 'boolean' ? r.tracking : d.tracking,
  };
}

// يُنظَّف قبل الحفظ (نفس قواعد القراءة) ويُحوَّل إلى نص JSON.
export function serializeMemoMeta(m: MemoMeta): string {
  const c = parseMemoMeta(JSON.stringify(m));
  return JSON.stringify(c);
}

// نص حقل متعدد الأسطر (كل سطر = جهة) ← مصفوفة.
export const linesToList = (t: string): string[] => list(String(t || '').split(/\r?\n/));
export const listToLines = (a: string[]): string => a.join('\n');
__SCD_FILE_A0__
mkdir -p "src/database"
cat > "src/database/memos-doc-schema.ts" <<'__SCD_FILE_A1__'
// SECURECASEDESK_DOC_TEMPLATE
// إضافة عمود واحد اختياري إلى جدول المذكرات لحفظ بيانات البرقية/المذكرة الرسمية (JSON): النوع، من، مكرر، السرية...
// لا يمسّ أي بيانات قائمة (العمود يبدأ NULL، والسجلات القديمة تُعامل كمذكرة). آمن للتكرار (idempotent).
// يُستدعى في initDatabase قبل initAuditSchema ليلتقط مشغّل التدقيق العمود الجديد.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface Db {
  execAsync(sql: string): Promise<void>;
  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
}

export async function initMemoDocSchema(db: Db): Promise<void> {
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(memos)');
  if (cols.length === 0) return; // الجدول غير موجود
  if (cols.some((c) => c.name === 'doc_meta')) return;
  await db.execAsync('ALTER TABLE memos ADD COLUMN doc_meta TEXT;');
  // المشغلات تُنشأ بـ IF NOT EXISTS بقائمة أعمدة ثابتة؛ تُحذف لتُعاد بالقائمة الجديدة في initAuditSchema.
  await db.execAsync(`
    DROP TRIGGER IF EXISTS audit_memos_insert;
    DROP TRIGGER IF EXISTS audit_memos_update;
    DROP TRIGGER IF EXISTS audit_memos_delete;
  `);
}
__SCD_FILE_A1__
mkdir -p "tests"
cat > "tests/memo-doc-schema.test.ts" <<'__SCD_FILE_A2__'
// ترحيل عمود memos.doc_meta (قالب البرقية/المذكرة) على قاعدة SQLite حقيقية: عمود واحد اختياري، السجلات القديمة سليمة، ويلتقطه التدقيق.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeDb } from './helpers/node-env';
import { initMemoDocSchema } from '../src/database/memos-doc-schema';
import { initAuditSchema } from '../src/database/audit-schema';
import { parseMemoMeta, serializeMemoMeta, defaultMeta } from '../src/modules/memos/memo-meta';

const cableMeta = { ...defaultMeta('cable'), from: 'جهة', secrecy: 'سري' };

describe('ترحيل قاعدة البيانات (SQLite حقيقية)', () => {
  function legacyDb(): NodeDb {
    const src = readFileSync(join(process.cwd(), 'src/database/db.ts'), 'utf8');
    const start = src.indexOf('export async function initDatabase()');
    const end = src.indexOf('await initCaseHistorySchema(database);');
    const db = new NodeDb();
    for (const m of src.slice(start, end).matchAll(/execAsync\(`([\s\S]*?)`\)/g)) db.raw.exec(m[1]);
    db.raw.exec(`INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1','admin','x','admin',1)`);
    db.raw.exec(`INSERT INTO memo_types (id, name, created_at) VALUES ('t1','نوع',1)`);
    db.raw.exec(`INSERT INTO memos (id, memo_number, memo_type_id, memo_date, recipient_organization, subject, body, status, created_by, created_at, updated_at)
      VALUES ('m-old','OLD-1','t1',1,'جهة قديمة','موضوع قديم','نص قديم','مسودة','u1',1,1)`);
    return db;
  }
  test('يضيف عموداً واحداً فقط، يبقي السجل القديم كما هو، ويتكرر بأمان', async () => {
    const db = legacyDb();
    const before = db.raw.prepare('PRAGMA table_info(memos)').all() as { name: string }[];
    assert.ok(!before.some((c) => c.name === 'doc_meta'));
    await initMemoDocSchema(db); await initMemoDocSchema(db);
    const after = db.raw.prepare('PRAGMA table_info(memos)').all() as { name: string }[];
    assert.equal(after.length, before.length + 1);
    assert.equal(after.filter((c) => c.name === 'doc_meta').length, 1);
    const row = db.raw.prepare("SELECT * FROM memos WHERE id = 'm-old'").get() as Record<string, unknown>;
    assert.equal(row.doc_meta, null); assert.equal(row.subject, 'موضوع قديم'); assert.equal(row.recipient_organization, 'جهة قديمة');
    assert.equal(parseMemoMeta(row.doc_meta as null).kind, 'memo');
  });
  test('مشغّل التدقيق يلتقط doc_meta بعد الترحيل', async () => {
    const db = legacyDb();
    await initMemoDocSchema(db);
    await initAuditSchema(db);
    db.raw.exec(`INSERT INTO memos (id, memo_number, memo_type_id, memo_date, recipient_organization, subject, body, status, created_by, created_at, updated_at, doc_meta)
      VALUES ('m-new','NEW-1','t1',2,'جهة','موضوع','نص','مسودة','u1',2,2,'${serializeMemoMeta(cableMeta).replace(/'/g, "''")}')`);
    const ev = db.raw.prepare("SELECT new_values FROM audit_event_queue WHERE entity_type = 'memos' AND entity_id = 'm-new'").get() as { new_values: string } | undefined;
    assert.ok(ev, 'حدث التدقيق موجود');
    assert.equal(parseMemoMeta(JSON.parse(ev!.new_values).doc_meta).kind, 'cable');
  });
});
__SCD_FILE_A2__

cat > "$BK/a.diff" <<'__SCD_PATCH_A__'
diff --git a/src/constants/identity.ts b/src/constants/identity.ts
index c794892..6a1d93b 100644
--- a/src/constants/identity.ts
+++ b/src/constants/identity.ts
@@ -8,8 +8,10 @@ export const Identity = {
   republic: 'الجمهورية اليمنية',
   criminalDept: 'إدارة البحث الجنائي',
   governorateFull: 'محافظة حجة',
+  // ترويسة البرقية/المذكرة الرسمية (النموذج المرجعي) — بالترتيب من الأعلى إلى الأسفل في الجهة اليمنى.
+  docHeaderLines: ['الجمهورية اليمنية', 'وزارة الداخلية', 'إدارة عام أمن م/ حجة', 'المباحث الجنائية م/ حجة'],
   bismillah: 'بسم الله الرحمن الرحيم',
-  memoDirectorTitle: 'مدير البحث الجنائي',
+  memoDirectorTitle: 'مدير البحث الجنائي / حجة',
   memoDirectorName: 'محمد المدومي',
   fullHeader: `وزارة الداخلية\nإدارة المباحث الجنائية\nم/ حجة`,
   loginTitle: 'نظام إدارة القضايا الأمنية',
diff --git a/src/database/audit-schema.ts b/src/database/audit-schema.ts
index 4222809..970fbbc 100644
--- a/src/database/audit-schema.ts
+++ b/src/database/audit-schema.ts
@@ -22,7 +22,7 @@ const AUDIT_TABLE_FIELDS: Record<string, string[]> = {
   memos: [
     'memo_number', 'memo_type_id', 'memo_date',
     'recipient_organization', 'subject', 'body',
-    'linked_case_id', 'status', 'created_by'
+    'linked_case_id', 'status', 'created_by', 'doc_meta'
   ],
   detainees: [
     'reference_number', 'full_name', 'category_id',
diff --git a/src/database/db.ts b/src/database/db.ts
index 94170f3..c6feef8 100644
--- a/src/database/db.ts
+++ b/src/database/db.ts
@@ -5,6 +5,7 @@ import { FileMode } from 'expo-file-system';
 import { initAuditSchema } from './audit-schema';
 import { initSyncSchema } from './sync-schema';
 import { initPersonsSchema } from './persons-schema';
+import { initMemoDocSchema } from './memos-doc-schema'; // SECURECASEDESK_DOC_TEMPLATE
 import { initCaseHistorySchema } from '../modules/cases/cases-schema';
 import { initAttachmentsSchema } from '../modules/attachments/attachments-schema';
 import { fsFile } from '@/modules/backup/fs-uri'; // SECURECASEDESK_FILE_URI_FIX
@@ -410,6 +411,9 @@ export async function initDatabase() {
   // ===== المرحلة 3: سجل تعديل القضايا (للإلحاق فقط) =====
   await initCaseHistorySchema(database);
 
+  // ===== قالب البرقية/المذكرة الرسمي: عمود doc_meta (قبل التدقيق ليلتقطه) =====
+  await initMemoDocSchema(database);
+
   // ===== v2.2 / وحدة المحتجزين / القسم 2: الأشخاص وفترات الاحتجاز (قبل التدقيق ليلتقط مشغلاتها) =====
   await initPersonsSchema(database);
 
__SCD_PATCH_A__
apply_patch "$BK/a.diff" || die "تعذر تطبيق تعديلات الهوية/قاعدة البيانات (الملفات تختلف عن النسخة المتوقعة)."
run_tests tests/memo-doc-schema.test.ts || die "فشل اختبار ترحيل قاعدة البيانات."
ok "المرحلة 1 اجتازت الاختبار"

# ───────────────────────── المرحلة 2: القالب (الترويسة، العنوان، الحقول، التوقيعات، التتبع) ─────────────────────────
step "المرحلة 2/5: قالب البرقية والمذكرة (HTML/PDF)"
mkdir -p "src/modules/memos"
cat > "src/modules/memos/memo-document.ts" <<'__SCD_FILE_B0__'
// SECURECASEDESK_MEMO_PRINT
// SECURECASEDESK_MEMO_TEMPLATE
// SECURECASEDESK_DOC_TEMPLATE
// يبني البرقية أو المذكرة الرسمية بصيغة HTML (A4 عمودي، عربي RTL) للتحويل إلى PDF أو للطباعة المباشرة.
// قالب واحد يستخدمه APK وEXE (المعاينة/الطباعة/PDF). دالة صرفة بلا React Native ليُختبر في Node.
// التصميم يحاكي النموذج الرسمي (برقية): ترويسة ثلاثية (الجهة يميناً | البسملة والشعار وسطاً | الرقم والتاريخ يساراً)،
// خط فاصل، ثم صف العنوان (مربع درجة السرية والمرجع يساراً + عنوان المستند وسطاً)، ثم من/إلى/مكرر/نسخة إلى،
// ثم نص المستند، العبارة الختامية، التوقيعات (مساحة فارغة للتوقيع والختم)، وجدول تتبع الإرسال والاستلام للبرقية.
// الترويسة والتوقيعات تظهر مرة واحدة (لا تتكرر مع تعدد الصفحات)؛ التذييل الصغير فقط يتكرر.

import { Identity } from '../../constants/identity';
import { escapeHtml as h } from '../reports/reports-format';
import { EMBLEM_SVG_DATA_URI } from './emblem-assets';
import { docKindLabel, parseMemoMeta, type MemoMeta } from './memo-meta';

export interface MemoPrintInput {
  memoNumber: string;
  memoDate: number;
  typeName: string;
  recipient: string;        // إلى (الجهة المرسل إليها)
  subject: string;
  body: string | null;
  caseNumber: string | null;
  status: string;
  meta?: MemoMeta | null;   // بيانات البرقية/المذكرة؛ غيابها = مذكرة بإعدادات افتراضية (سجلات قديمة)
}

const CSS = `
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { direction: rtl; text-align: right; font-family: 'Traditional Arabic','Noto Naskh Arabic','Noto Sans Arabic','Droid Arabic Naskh','Sakkal Majalla','Cairo','Tahoma','Arial',sans-serif; font-size: 14pt; color: #111; line-height: 1.8; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.wrap { width: 100%; border-collapse: collapse; }
.wrap > thead > tr > td, .wrap > tfoot > tr > td { height: 12mm; padding: 0; }
.wrap > tbody > tr > td { padding: 0 14mm; vertical-align: top; }
.content { min-height: 0; }
.content.tall { min-height: 229mm; } /* يدفع جدول التتبع إلى أسفل الصفحة كما في النموذج */
.hd { width: 100%; border-collapse: collapse; table-layout: fixed; }
.hd td { vertical-align: top; padding: 0; }
.hd .r { width: 34%; text-align: center; font-weight: 700; font-size: 11.5pt; line-height: 1.5; }
.hd .c { width: 32%; text-align: center; }
.hd .l { width: 34%; text-align: right; font-weight: 700; font-size: 11.5pt; line-height: 1.9; padding-top: 4mm; padding-right: 8mm; }
.hd .l div { white-space: nowrap; }
.bism { font-size: 11pt; font-weight: 700; line-height: 1.4; }
.emblem { display: block; margin: 2mm auto 0; width: 30mm; height: auto; }
.rule { border: 0; border-top: 1.4pt solid #111; margin: 3mm 0 0; }
.tt { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 3mm; }
.tt td { vertical-align: middle; padding: 0; }
.tt .tsp { width: 30%; }
.tt .ttl { width: 40%; text-align: center; font-weight: 700; font-size: 20pt; line-height: 1.4; }
.tt .bx { width: 30%; }
.box { border: 2.2pt double #222; padding: 1.5mm 3mm; font-weight: 700; font-size: 11.5pt; line-height: 1.7; min-height: 15mm; }
.box div { white-space: nowrap; overflow: hidden; }
.flds { margin-top: 5mm; }
.f { font-size: 12.5pt; line-height: 1.6; margin-bottom: 1.5mm; }
.f b { font-weight: 800; font-size: 13pt; margin-left: 1.5mm; }
.subj { margin-top: 4mm; font-weight: 700; font-size: 14.5pt; text-decoration: underline; text-underline-offset: 3pt; }
.ref { margin-top: 1mm; font-size: 12pt; }
.body { margin-top: 6mm; white-space: pre-wrap; text-align: justify; font-size: 14pt; line-height: 2; orphans: 3; widows: 3; }
/* آخر فقرة من النص (.tail) + الخاتمة + التوقيع (.fin) تبقى معاً: لا تنزل الخاتمة أو التوقيع وحدهما إلى صفحة جديدة. */
.end .body { margin-top: 0 !important; }
.tail { break-after: avoid; page-break-after: avoid; }
.tail.keep { break-inside: avoid; page-break-inside: avoid; }
.fin { break-inside: avoid; page-break-inside: avoid; }
.close { margin-top: 5mm; text-align: center; font-weight: 700; font-size: 14pt; break-after: avoid; page-break-after: avoid; }
.signs { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 7mm; break-inside: avoid; page-break-inside: avoid; }
.signs td { width: 50%; text-align: center; vertical-align: top; padding: 0 4mm; }
.signs .t { font-weight: 700; font-size: 13pt; line-height: 1.6; }
.signs .n { font-weight: 700; font-size: 13.5pt; line-height: 1.6; }
.signs .space { height: 24mm; }
.trk { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 6mm; break-inside: avoid; page-break-inside: avoid; }
.trk th, .trk td { border: 1pt solid #222; text-align: center; vertical-align: middle; padding: 0 1mm; font-size: 10.5pt; line-height: 1.3; }
.trk th { font-weight: 700; height: 7.5mm; }
.trk td { height: 11mm; }
/* التذييل ثابت أسفل الصفحة في كل صفحة (خارج التدفق) فلا يدفع محتوى المستند لصفحة جديدة. */
.foot { position: fixed; left: 8mm; right: 8mm; bottom: 4mm; text-align: center; font-size: 8pt; line-height: 1.3; color: #777; }
/* مستوى ضغط 1: تقليص المسافات فقط لتتسع في صفحة واحدة. */
body.c1 .content.tall { min-height: 233mm; }
body.c1 .emblem { width: 26mm; }
body.c1 .flds { margin-top: 3mm; }
body.c1 .subj { margin-top: 3mm; }
body.c1 .body { margin-top: 4mm; font-size: 13.5pt; line-height: 1.75; }
body.c1 .close { margin-top: 3mm; }
body.c1 .signs { margin-top: 4mm; }
body.c1 .signs .space { height: 17mm; }
body.c1 .trk { margin-top: 4mm; }
body.c1 .trk td { height: 9mm; }
/* مستوى ضغط 2: خط أصغر قليلاً (يبقى مقروءاً) عندما لا يكفي المستوى 1. */
body.c2 .content.tall { min-height: 238mm; }
body.c2 .emblem { width: 22mm; }
body.c2 .tt .ttl { font-size: 17pt; }
body.c2 .box { min-height: 12mm; font-size: 10.5pt; line-height: 1.5; }
body.c2 .flds { margin-top: 2mm; }
body.c2 .f { font-size: 11.5pt; line-height: 1.45; margin-bottom: 0.5mm; }
body.c2 .subj { margin-top: 2mm; font-size: 13.5pt; }
body.c2 .body { margin-top: 2mm; font-size: 12.5pt; line-height: 1.6; }
body.c2 .close { margin-top: 2mm; font-size: 13pt; }
body.c2 .signs { margin-top: 2mm; }
body.c2 .signs .space { height: 12mm; }
body.c2 .trk { margin-top: 3mm; }
body.c2 .trk th { height: 6mm; }
body.c2 .trk td { height: 7.5mm; }
`;

const arDate = (ts: number) => {
  const d = new Date(ts);
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
};

const metaOf = (m: MemoPrintInput): MemoMeta => m.meta ?? parseMemoMeta(null);

// تقدير ارتفاع المستند بوحدة «سطر نص عادي» لاختيار مستوى الضغط قبل الطباعة (دالة صرفة، لا تعتمد على المتصفح).
// الهدف: المستند الذي يتجاوز الصفحة بقليل تُضغط مسافاته لتبقى في صفحة واحدة بدل أن ينزل التوقيع وحده.
const CHARS_PER_LINE = 80; // تقدير متحفّظ لعدد الأحرف في سطر النص بعرض ~182mm وخط 14pt
// أقصى أسطر نص تتسع في صفحة واحدة لكل مستوى (مُعايَرة بالطباعة الفعلية لهذا القالب، مع هامش سطر).
export const MEMO_LINE_CAPACITY = { c0: 6, c1: 10, c2: 15 } as const;

export function estimateMemoLines(m: MemoPrintInput): number {
  const meta = metaOf(m);
  const paras = String(m.body || '').split('\n');
  let lines = 0;
  for (const p of paras) lines += Math.max(1, Math.ceil(p.length / CHARS_PER_LINE));
  if (meta.kind === 'memo') lines += Math.max(0, Math.ceil((m.subject.length + 9) / 55) - 1);
  lines += Math.max(0, Math.ceil((m.recipient.length + 6) / 60) - 1);
  lines += Math.max(0, Math.ceil((meta.from.length + 6) / 60) - 1);
  // كل جهة «مكرر» أو «نسخة إلى» تأخذ سطراً (أقل من سطر النص العادي)، فتُحسب بنصف سطر.
  lines += Math.ceil((meta.cc.length + meta.copyTo.length) / 2);
  if (meta.signatories.length === 0) lines -= 1;
  return Math.max(0, lines);
}

export type MemoFitLevel = 0 | 1 | 2;
export function memoFitLevel(m: MemoPrintInput): MemoFitLevel {
  const n = estimateMemoLines(m);
  if (n <= MEMO_LINE_CAPACITY.c0) return 0;
  if (n <= MEMO_LINE_CAPACITY.c1) return 1;
  if (n <= MEMO_LINE_CAPACITY.c2) return 2;
  return 0; // أطول من صفحة حتى مع الضغط: ترقيم طبيعي، والخاتمة والتوقيع يبقيان معاً في الصفحة الأخيرة.
}

// يفصل آخر فقرة من النص لتبقى ملاصقة للخاتمة والتوقيع (منعاً لانفراد التوقيع بصفحة).
// gaps = عدد الأسطر الفارغة بين باقي النص وآخر فقرة (تُحفظ كما كتبها المستخدم).
export function splitMemoBody(body: string | null): { main: string; gaps: number; tail: string } {
  const text = String(body || '').replace(/\s+$/, '');
  const cut = text.lastIndexOf('\n');
  if (cut < 0) return { main: '', gaps: 0, tail: text };
  let e = cut;
  while (e > 0 && text[e - 1] === '\n') e--;
  return { main: text.slice(0, e), gaps: cut - e, tail: text.slice(cut + 1) };
}

const field = (label: string, value: string) =>
  '<div class="f"><b>' + h(label) + ' /</b>' + h(value) + '</div>';

// جدول تتبع الإرسال والاستلام (كما في النموذج المرجعي): الأعمدة من اليمين إلى اليسار.
function trackingTable(): string {
  return '<table class="trk"><colgroup>' + '<col/>'.repeat(8) + '</colgroup><thead>' +
    '<tr><th colspan="2">الوقت</th><th colspan="2">الرقم</th><th rowspan="2">التاريخ</th><th colspan="3">استلام البرقية لدى العمليات</th></tr>' +
    '<tr><th>استلام</th><th>إرسال</th><th>المرسل</th><th>المستلم</th><th>الوقت</th><th>التاريخ</th><th>التوقيع</th></tr>' +
    '</thead><tbody><tr>' + '<td>&nbsp;</td>'.repeat(8) + '</tr></tbody></table>';
}

export function renderMemoHtml(m: MemoPrintInput, opts?: { fitLevel?: MemoFitLevel }): string {
  const meta = metaOf(m);
  const kindLabel = docKindLabel(meta.kind);
  const lvl = opts?.fitLevel ?? memoFitLevel(m);
  const { main: bodyMain, gaps, tail: bodyTail } = splitMemoBody(m.body);
  const bodyGaps = '<div class="body">&#8203;</div>'.repeat(gaps);

  const fields =
    (meta.from ? field('من', meta.from) : '') +
    (m.recipient ? field('إلى', m.recipient) : '') +
    meta.cc.map((c) => field('مكرر', c)).join('') +
    meta.copyTo.map((c) => field('نسخة إلى', c)).join('');

  const sigs = meta.signatories.length
    ? '<table class="signs"><tr>' + [0, 1].map((i) => {
        const s = meta.signatories[i];
        return '<td>' + (s ? '<div class="t">' + h(s.title) + '</div><div class="n">' + h(s.name) + '</div>' : '') + '<div class="space"></div></td>';
      }).join('') + '</tr></table>'
    : '';

  const tall = meta.tracking;
  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>' + h(kindLabel + ' ' + m.memoNumber) + '</title><style>' + CSS + '</style></head><body' + (lvl ? ' class="c' + lvl + '"' : '') + '>' +
    '<div class="foot">' + h(Identity.appName + ' ' + Identity.appVersion) + ' — وثيقة رسمية سرية — ' + h(m.memoNumber) + '</div>' +
    '<table class="wrap"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td>' +
    '<div class="content' + (tall ? ' tall' : '') + '">' +
    // الترويسة: العمود الأول في RTL هو الأيمن.
    '<table class="hd"><tr>' +
    '<td class="r">' + Identity.docHeaderLines.map((t) => '<div>' + h(t) + '</div>').join('') + '</td>' +
    '<td class="c"><div class="bism">' + h(Identity.bismillah) + '</div>' +
    '<img class="emblem" alt="" src="' + EMBLEM_SVG_DATA_URI + '"/></td>' +
    '<td class="l"><div>الرقم : <bdi>' + h(m.memoNumber) + '</bdi></div>' +
    '<div>التاريخ : <bdi>' + h(arDate(m.memoDate)) + 'م</bdi></div></td>' +
    '</tr></table>' +
    '<hr class="rule"/>' +
    // صف العنوان: اليمين فراغ، الوسط العنوان الديناميكي، اليسار مربع درجة السرية والمرجع.
    '<table class="tt"><tr><td class="tsp"></td><td class="ttl">(' + h(kindLabel) + ')</td>' +
    '<td class="bx"><div class="box"><div>درجة السرية / ' + h(meta.secrecy) + '</div><div>المرجع / ' + h(meta.reference) + '</div></div></td></tr></table>' +
    '<div class="flds">' + fields + '</div>' +
    (meta.kind === 'memo' ? '<div class="subj">الموضوع : ' + h(m.subject) + '</div>' : '') +
    (m.caseNumber ? '<div class="ref">مرتبطة بالقضية رقم : <bdi>' + h(m.caseNumber) + '</bdi></div>' : '') +
    '<div class="body">' + h(bodyMain) + '</div>' + bodyGaps +
    '<div class="end"><div class="body tail' + (bodyTail.length <= 320 ? ' keep' : '') + '">' + h(bodyTail) + '</div>' +
    '<div class="fin">' + (meta.closing ? '<div class="close">' + h(meta.closing) + '</div>' : '') + sigs + '</div></div>' +
    '</div>' +
    (meta.tracking ? trackingTable() : '') +
    '</td></tr></tbody></table></body></html>';
}

// اسم ملف آمن: أحرف عربية/لاتينية/أرقام فقط.
export function memoPdfFileName(memoNumber: string, kind: 'cable' | 'memo' = 'memo'): string {
  const base = String(memoNumber).replace(/[^؀-ۿa-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'memo';
  return (kind === 'cable' ? 'cable_' : 'memo_') + base + '.pdf';
}
__SCD_FILE_B0__
mkdir -p "tests"
cat > "tests/memo-layout.test.ts" <<'__SCD_FILE_B1__'
// تخطيط البرقية/المذكرة الرسمية: التوقيع لا ينفصل عن الخاتمة وآخر فقرة، والمستند المتوسط يُضغط ليبقى في صفحة واحدة.
// السعات (MEMO_LINE_CAPACITY) مُعايَرة بطباعة PDF فعلية لهذا القالب (A4)؛ إن تغيّر CSS يجب إعادة المعايرة.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMemoHtml, memoFitLevel, estimateMemoLines, splitMemoBody, MEMO_LINE_CAPACITY, type MemoPrintInput } from '../src/modules/memos/memo-document';
import { defaultMeta } from '../src/modules/memos/memo-meta';

const base: MemoPrintInput = { memoNumber: '2026/001', memoDate: new Date(2026, 11, 3).getTime(), typeName: 'عام',
  recipient: 'مدير إدارة التحقيقات', subject: 'تنظيم ومتابعة سير العمل اليومي', body: 'نص', caseNumber: '5868', status: 'مسودة' };
const para = 'نؤكد على ضرورة متابعة سير العمل اليومي والاهتمام بإنجاز القضايا المحالة إلى القسم والعمل على تحديث بياناتها أولاً بأول.';

describe('تخطيط المستند — التوقيع مع الخاتمة', () => {
  test('الخاتمة والتوقيع داخل كتلة .fin واحدة لا تنكسر، وآخر فقرة قبلها مباشرة', () => {
    const h = renderMemoHtml({ ...base, body: 'فقرة أولى\n\nفقرة أخيرة' });
    assert.ok(/\.fin \{[^}]*break-inside: avoid/.test(h));
    assert.ok(/\.tail \{[^}]*break-after: avoid/.test(h));
    const i = h.indexOf('class="fin"');
    assert.ok(i > 0 && h.indexOf('وتقبلوا خالص تحياتنا') > i && h.indexOf('محمد المدومي') > h.indexOf('وتقبلوا خالص تحياتنا'));
    assert.ok(h.indexOf('فقرة أخيرة') < i && h.indexOf('فقرة أخيرة') > h.indexOf('class="end"'));
  });
  test('التذييل ثابت خارج التدفق فلا يدفع المحتوى لصفحة جديدة، ولا إطار صفحة في النموذج', () => {
    const h = renderMemoHtml(base);
    assert.ok(/\.foot \{[^}]*position: fixed/.test(h));
    assert.ok(h.indexOf('class="foot"') < h.indexOf('<table class="wrap">'));
    assert.ok(!h.includes('class="frame"'));
  });
  test('الترويسة والتوقيعات مرة واحدة في النص (لا تكرار مع تعدد الصفحات)', () => {
    const h = renderMemoHtml({ ...base, body: Array.from({ length: 60 }, () => para).join('\n') });
    assert.equal(h.split('class="hd"').length - 1, 1);
    assert.equal(h.split('class="signs"').length - 1, 1);
    assert.ok(!/\.wrap > thead[^}]*content/.test(h)); // thead مجرد فراغ هامش، لا ترويسة مكررة
  });
});

describe('تخطيط المستند — مستوى الضغط', () => {
  const mk = (n: number): MemoPrintInput => ({ ...base, meta: defaultMeta('cable'), body: Array.from({ length: n }, () => 'سطر قصير').join('\n') });
  test('قصير بلا ضغط، ومتوسط يُضغط تدريجياً، وطويل جداً بترقيم طبيعي', () => {
    // يُطرح سطران من عدّ الأسطر الفارغة المضافة؛ البرقية الافتراضية بلا مكرر فالتقدير = عدد الأسطر مباشرة.
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c0)), 0);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c0 + 1)), 1);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c1 + 1)), 2);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c2 + 1)), 0);
  });
  test('مستند متوسط يُصنَّف ضمن مستوى ضغط ويحمل class في body', () => {
    const body = [para + ' ' + para, 'كما نؤكد على رفع تقرير دوري يوضح مستوى الإنجاز والمعوقات التي تواجه سير العمل.', 'شاكرين لكم حسن تعاونكم.', 'وتقبلوا خالص التحية والتقدير.'].join('\n\n');
    assert.ok(memoFitLevel({ ...base, body }) >= 1);
    assert.ok(renderMemoHtml({ ...base, body }).includes('<body class="c'));
  });
  test('الأسطر الفارغة وجهات المكرر والنسخة تُحسب في التقدير', () => {
    assert.ok(estimateMemoLines({ ...base, body: 'أ\n\n\nب' }) >= 4);
    const withCc = { ...base, body: 'أ', meta: { ...defaultMeta('cable'), cc: ['س', 'ص', 'ع', 'ف'], copyTo: ['ك', 'ل'] } };
    assert.ok(estimateMemoLines(withCc) > estimateMemoLines({ ...base, body: 'أ' }));
  });
  test('جدول التتبع يُبقى أسفل الصفحة عبر min-height في كل مستوى ضغط', () => {
    const css = renderMemoHtml({ ...base, meta: defaultMeta('cable') });
    for (const re of [/\.content\.tall \{ min-height: \d+mm/, /body\.c1 \.content\.tall \{ min-height: \d+mm/, /body\.c2 \.content\.tall \{ min-height: \d+mm/]) assert.match(css, re);
  });
});

describe('splitMemoBody', () => {
  test('يحفظ الأسطر الفارغة ويعزل آخر فقرة', () => {
    assert.deepEqual(splitMemoBody('أ\n\nب'), { main: 'أ', gaps: 1, tail: 'ب' });
    assert.deepEqual(splitMemoBody('أ\nب'), { main: 'أ', gaps: 0, tail: 'ب' });
    assert.deepEqual(splitMemoBody('فقرة واحدة\n\n'), { main: '', gaps: 0, tail: 'فقرة واحدة' });
    assert.deepEqual(splitMemoBody(null), { main: '', gaps: 0, tail: '' });
  });
  test('لا يضيع أي نص ويبقى الهروب من HTML', () => {
    const h = renderMemoHtml({ ...base, body: 'أ <b>\n\nب' });
    assert.ok(h.includes('أ &lt;b&gt;') && h.includes('>ب<'));
  });
});
__SCD_FILE_B1__
mkdir -p "tests"
cat > "tests/memo-template.test.ts" <<'__SCD_FILE_B2__'
// قالب البرقية/المذكرة الرسمي (النموذج المرجعي): الترويسة، العنوان الديناميكي، من/إلى/مكرر، التوقيعات، جدول التتبع،
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { renderMemoHtml, memoPdfFileName, type MemoPrintInput } from '../src/modules/memos/memo-document';
import { defaultMeta, parseMemoMeta, serializeMemoMeta, linesToList, DEFAULT_CLOSING, type MemoMeta } from '../src/modules/memos/memo-meta';

const cableMeta: MemoMeta = {
  ...defaultMeta('cable'), from: 'مدير أمن المحافظة + مدير مباحث المحافظة', cc: ['مدير إدارة القيادة والسيطرة', 'مدير عام المباحث الجنائية'],
  copyTo: ['العمليات'], secrecy: 'سري', reference: '12/ب',
  signatories: [{ title: 'مدير البحث الجنائي / حجة', name: 'محمد المدومي' }, { title: 'مدير أمن المحافظة', name: 'حسن القاسمي' }],
};
const cable: MemoPrintInput = { memoNumber: '2026/009', memoDate: new Date(2026, 11, 3).getTime(), typeName: 'تكليفات', recipient: 'مدير أمن منطقة الشرفين',
  subject: 'ضبط مطلوبين', body: 'يتم سرعة ضبط وإيصال المطلوبين.', caseNumber: null, status: 'مسودة', meta: cableMeta };
const memo: MemoPrintInput = { ...cable, meta: { ...defaultMeta('memo'), secrecy: '', reference: '' }, caseNumber: '5868' };

describe('الترويسة الرسمية', () => {
  test('الجهة اليمنى بالأسماء والترتيب المطلوبين، ولا «إدارة البحث الجنائي»', () => {
    const h = renderMemoHtml(cable);
    const idx = ['الجمهورية اليمنية', 'وزارة الداخلية', 'إدارة عام أمن م/ حجة', 'المباحث الجنائية م/ حجة'].map((t) => h.indexOf('<div>' + t + '</div>'));
    assert.ok(idx.every((i) => i > 0), 'كل سطر موجود');
    assert.deepEqual([...idx].sort((a, b) => a - b), idx, 'الترتيب محفوظ');
    assert.ok(!h.includes('إدارة البحث الجنائي'));
  });
  test('الوسط: البسملة والشعار؛ اليسار: الرقم والتاريخ ومربع السرية والمرجع', () => {
    const h = renderMemoHtml(cable);
    assert.ok(h.includes('بسم الله الرحمن الرحيم') && h.includes('data:image/svg+xml;base64,'));
    assert.ok(h.includes('الرقم : <bdi>2026/009</bdi>') && h.includes('التاريخ : <bdi>2026/12/3م</bdi>'));
    assert.ok(h.includes('درجة السرية / سري') && h.includes('المرجع / 12/ب'));
    assert.ok(h.indexOf('class="rule"') > h.indexOf('class="hd"') && h.indexOf('class="rule"') < h.indexOf('class="tt"'));
  });
});

describe('العنوان الديناميكي ونوع المستند', () => {
  test('برقية ← (برقية) وملف cable_، ومذكرة ← (مذكرة) وملف memo_', () => {
    assert.ok(renderMemoHtml(cable).includes('>(برقية)<') && !renderMemoHtml(cable).includes('>(مذكرة)<'));
    assert.ok(renderMemoHtml(memo).includes('>(مذكرة)<') && !renderMemoHtml(memo).includes('>(برقية)<'));
    assert.equal(memoPdfFileName('2026/009', 'cable'), 'cable_2026_009.pdf');
    assert.equal(memoPdfFileName('2026/009', 'memo'), 'memo_2026_009.pdf');
  });
  test('البرقية بلا سطر «الموضوع» (كالنموذج)، والمذكرة بالموضوع ورقم القضية', () => {
    assert.ok(!renderMemoHtml(cable).includes('الموضوع :'));
    const h = renderMemoHtml(memo);
    assert.ok(h.includes('الموضوع : ضبط مطلوبين') && h.includes('مرتبطة بالقضية رقم'));
  });
  test('سجل قديم بلا meta يُطبع كمذكرة بلا جدول تتبع', () => {
    const h = renderMemoHtml({ ...memo, meta: undefined });
    assert.ok(h.includes('>(مذكرة)<') && !h.includes('class="trk"'));
  });
});

describe('من / إلى / مكرر / نسخة إلى', () => {
  test('تظهر بالترتيب ومن بيانات المستند، وكل جهة مكرر في سطر', () => {
    const h = renderMemoHtml(cable);
    const pos = ['من /</b>مدير أمن المحافظة', 'إلى /</b>مدير أمن منطقة الشرفين', 'مكرر /</b>مدير إدارة القيادة', 'مكرر /</b>مدير عام المباحث', 'نسخة إلى /</b>العمليات'].map((t) => h.indexOf(t));
    assert.ok(pos.every((i) => i > 0), JSON.stringify(pos));
    assert.deepEqual([...pos].sort((a, b) => a - b), pos);
    assert.ok(pos[4] < h.indexOf('class="body"'), 'الحقول قبل النص');
  });
  test('الحقول الفارغة لا تُطبع، والنص يُهرَّب', () => {
    const h = renderMemoHtml({ ...cable, recipient: 'أ <i>', meta: { ...cableMeta, from: '', cc: [], copyTo: [] } });
    assert.ok(!h.includes('من /') && !h.includes('مكرر /') && !h.includes('نسخة إلى /'));
    assert.ok(h.includes('أ &lt;i&gt;') && !h.includes('أ <i>'));
  });
});

describe('النص والختام والتوقيعات', () => {
  test('لا نص ثابت في القالب: النص من المستخدم فقط، والختام الافتراضي حسب النوع وقابل للتغيير', () => {
    assert.equal(DEFAULT_CLOSING.cable, 'مرسل للتنفيذ.');
    assert.ok(renderMemoHtml(cable).includes('مرسل للتنفيذ.'));
    assert.ok(renderMemoHtml({ ...cable, meta: { ...cableMeta, closing: 'للعلم والتنفيذ' } }).includes('للعلم والتنفيذ'));
    assert.ok(!renderMemoHtml({ ...cable, meta: { ...cableMeta, closing: '' } }).includes('class="close"'));
    assert.ok(!renderMemoHtml({ ...cable, body: '' }).includes('تحية طيبة'));
  });
  test('توقيعان بمساحة فارغة للتوقيع والختم، بلا صور أو توقيع مُنشأ', () => {
    const h = renderMemoHtml(cable);
    assert.ok(h.includes('مدير البحث الجنائي / حجة') && h.includes('محمد المدومي') && h.includes('حسن القاسمي'));
    assert.equal(h.split('class="space"').length - 1, 2);
    assert.equal(h.split('<img').length - 1, 1, 'الشعار فقط، لا صورة توقيع أو ختم');
    assert.ok(h.indexOf('محمد المدومي') < h.indexOf('حسن القاسمي'), 'الأول يميناً (أول خلية في RTL)');
  });
  test('توقيع واحد فقط: خلية ثانية فارغة، وبلا توقيعات: لا جدول توقيع', () => {
    const one = renderMemoHtml({ ...cable, meta: { ...cableMeta, signatories: [cableMeta.signatories[0]] } });
    assert.equal(one.split('<div class="t">').length - 1, 1);
    assert.ok(!renderMemoHtml({ ...cable, meta: { ...cableMeta, signatories: [] } }).includes('class="signs"'));
  });
});

describe('جدول التتبع', () => {
  test('كل الأعمدة المطلوبة بترتيب النموذج، وصف فارغ للتعبئة', () => {
    const h = renderMemoHtml(cable);
    const t = h.slice(h.indexOf('<table class="trk">'));
    const order = ['>الوقت<', '>الرقم<', '>التاريخ<', 'استلام البرقية لدى العمليات', '>استلام<', '>إرسال<', '>المرسل<', '>المستلم<', '>التوقيع<'].map((x) => t.indexOf(x));
    assert.ok(order.every((i) => i > 0), JSON.stringify(order));
    assert.equal(t.split('<td>&nbsp;</td>').length - 1, 8);
    assert.ok(/\.trk \{[^}]*break-inside: avoid/.test(h));
  });
  test('يظهر في البرقية افتراضياً وفي المذكرة بالاختيار فقط', () => {
    assert.ok(renderMemoHtml(cable).includes('class="trk"'));
    assert.ok(!renderMemoHtml(memo).includes('class="trk"'));
    assert.ok(renderMemoHtml({ ...memo, meta: { ...memo.meta!, tracking: true } }).includes('class="trk"'));
  });
});

describe('بيانات المستند (doc_meta)', () => {
  test('قراءة آمنة: JSON تالف أو غير معروف → مذكرة افتراضية، ولا استثناء', () => {
    for (const bad of [null, '', '{', 'null', '5', '"x"', '[]']) assert.equal(parseMemoMeta(bad).kind, 'memo');
    assert.equal(parseMemoMeta('{"kind":"cable"}').tracking, true);
    assert.equal(parseMemoMeta('{"kind":"zzz"}').kind, 'memo');
  });
  test('التنظيف عند الحفظ: قصّ الفراغات وحدود الأعداد والأطوال، وتوقيعان كحدّ أقصى', () => {
    const m = parseMemoMeta(serializeMemoMeta({ ...cableMeta, cc: Array.from({ length: 30 }, (_, i) => ' ج' + i + ' '), from: 'ب'.repeat(999),
      signatories: [{ title: 'أ', name: 'ب' }, { title: 'ج', name: 'د' }, { title: 'هـ', name: 'و' }] }));
    assert.equal(m.cc.length, 12); assert.equal(m.cc[0], 'ج0'); assert.equal(m.from.length, 300); assert.equal(m.signatories.length, 2);
  });
  test('linesToList يتجاهل الأسطر الفارغة', () => assert.deepEqual(linesToList('أ\n\n  ب  \r\n'), ['أ', 'ب']));
});
__SCD_FILE_B2__

cat > "$BK/b.diff" <<'__SCD_PATCH_B__'
diff --git a/tests/export-formats.test.ts b/tests/export-formats.test.ts
index a04ec2b..b16c688 100644
--- a/tests/export-formats.test.ts
+++ b/tests/export-formats.test.ts
@@ -70,7 +70,7 @@ describe('خطاب المذكرة', () => {
     recipient: 'السجن المركزي', subject: 'احظار الفرد <script>', body: 'طلب تحظير الشخص\nسطر ثان', caseNumber: '2555', status: 'مرسلة' };
   test('يحوي كل عناصر الورقة الرسمية ويهرّب HTML', () => {
     const h = renderMemoHtml(memo);
-    for (const t of ['الجمهورية اليمنية', 'وزارة الداخلية', 'إدارة البحث الجنائي', 'محافظة حجة', 'بسم الله الرحمن الرحيم', 'data:image/svg+xml;base64,', '1757', 'الأخوة / السجن المركزي', 'المحترم', 'تحية طيبة', 'الموضوع :', '2555', 'وتقبلوا خالص تحياتنا', 'مدير البحث الجنائي', 'محمد المدومي', 'size: A4 portrait', 'class="frame"']) assert.ok(h.includes(t), t);
+    for (const t of ['الجمهورية اليمنية', 'وزارة الداخلية', 'إدارة عام أمن م/ حجة', 'المباحث الجنائية م/ حجة', 'بسم الله الرحمن الرحيم', 'data:image/svg+xml;base64,', '1757', 'إلى /</b>السجن المركزي', '(مذكرة)', 'الموضوع :', '2555', 'وتقبلوا خالص تحياتنا', 'مدير البحث الجنائي / حجة', 'محمد المدومي', 'size: A4 portrait', 'درجة السرية', 'المرجع']) assert.ok(h.includes(t), t);
     assert.ok(!h.includes('<script>') && h.includes('&lt;script&gt;'));
   });
   test('دون قضية مرتبطة لا يظهر سطر القضية، واسم الملف آمن', () => {
__SCD_PATCH_B__
apply_patch "$BK/b.diff" || die "تعذر تحديث اختبار export-formats."
run_tests tests/memo-template.test.ts tests/memo-layout.test.ts tests/export-formats.test.ts || die "فشلت اختبارات القالب."
ok "المرحلة 2 اجتازت الاختبار"

# ───────────────────────── المرحلة 3: ربط الخدمات (الحفظ والتصدير) ─────────────────────────
step "المرحلة 3/5: ربط الحفظ والتصدير بالبيانات الجديدة"
cat > "$BK/c.diff" <<'__SCD_PATCH_C__'
diff --git a/src/services/memo-export.service.ts b/src/services/memo-export.service.ts
index cf8c979..9c369a8 100644
--- a/src/services/memo-export.service.ts
+++ b/src/services/memo-export.service.ts
@@ -12,6 +12,7 @@ import { requirePerm, ForbiddenError, type Session } from '@/security/guard';
 import { resolveCaseScope, caseDepartmentAllowed } from '@/security/case-scope';
 import { recordSystemEvent } from '@/modules/audit/audit-integration';
 import { renderMemoHtml, memoPdfFileName, type MemoPrintInput } from '@/modules/memos/memo-document';
+import { parseMemoMeta } from '@/modules/memos/memo-meta'; // SECURECASEDESK_DOC_TEMPLATE
 
 export class MemoExportError extends Error {
   constructor(public readonly code: 'NOT_FOUND' | 'SHARE_UNAVAILABLE' | 'PDF_INVALID' | 'SAVE_FAILED') {
@@ -38,9 +39,9 @@ async function loadMemo(session: Session | null | undefined, memoId: string): Pr
   if (!u || Number(u.is_active) !== 1) throw new ForbiddenError('memos.view');
   const m = await db.getFirstAsync<{
     id: string; memo_number: string; memo_date: number; recipient_organization: string; subject: string;
-    body: string | null; linked_case_id: string | null; status: string; type_name: string | null;
+    body: string | null; linked_case_id: string | null; status: string; type_name: string | null; doc_meta: string | null;
   }>(
-    `SELECT m.id, m.memo_number, m.memo_date, m.recipient_organization, m.subject, m.body, m.linked_case_id, m.status,
+    `SELECT m.id, m.memo_number, m.memo_date, m.recipient_organization, m.subject, m.body, m.linked_case_id, m.status, m.doc_meta,
             t.name AS type_name
      FROM memos m LEFT JOIN memo_types t ON t.id = m.memo_type_id WHERE m.id = ?`, [memoId]);
   if (!m) throw new MemoExportError('NOT_FOUND');
@@ -60,7 +61,7 @@ async function loadMemo(session: Session | null | undefined, memoId: string): Pr
     id: m.id,
     input: {
       memoNumber: m.memo_number, memoDate: m.memo_date, typeName: m.type_name ?? '—', recipient: m.recipient_organization,
-      subject: m.subject, body: m.body, caseNumber, status: m.status,
+      subject: m.subject, body: m.body, caseNumber, status: m.status, meta: parseMemoMeta(m.doc_meta),
     },
   };
 }
@@ -89,7 +90,7 @@ export function purgeMemoPdfCache(): void {
 // ينشئ PDF مؤقتاً في الكاش ويتحقق من صحته.
 async function buildPdf(l: Loaded): Promise<{ file: File; bytes: Uint8Array; name: string }> {
   purgeMemoPdfCache();
-  const name = memoPdfFileName(l.input.memoNumber);
+  const name = memoPdfFileName(l.input.memoNumber, l.input.meta?.kind);
   const { uri } = await Print.printToFileAsync({ html: renderMemoHtml(l.input), width: 595, height: 842 });
   const file = new File(cacheDir(), name);
   if (file.exists) file.delete();
diff --git a/src/services/memos.service.ts b/src/services/memos.service.ts
index 227d789..95416bc 100644
--- a/src/services/memos.service.ts
+++ b/src/services/memos.service.ts
@@ -2,6 +2,7 @@ import * as Crypto from 'expo-crypto';
 import { getDb } from '@/database/db';
 import { requirePerm, ForbiddenError, type Session } from '@/security/guard';
 import { resolveCaseScope, memoScopeSql, caseDepartmentAllowed } from '@/security/case-scope'; // SECURECASEDESK_FIX_L1_G1_G2
+import { serializeMemoMeta, type MemoMeta } from '@/modules/memos/memo-meta'; // SECURECASEDESK_DOC_TEMPLATE
 
 export interface MemoItem {
   id: string;
@@ -16,6 +17,7 @@ export interface MemoItem {
   created_by: string;
   created_at: number;
   updated_at: number;
+  doc_meta?: string | null; // بيانات البرقية/المذكرة (JSON)؛ NULL للسجلات القديمة = مذكرة
 }
 
 export interface MemoTypeItem {
@@ -31,6 +33,7 @@ export interface NewMemoInput {
   subject: string;
   body: string;
   linkedCaseId: string | null;
+  meta?: MemoMeta; // نوع المستند (برقية/مذكرة) وحقول المراسلة والتوقيعات وجدول التتبع
 }
 
 export class DuplicateMemoError extends Error {
@@ -92,7 +95,7 @@ export async function insertMemo(
     );
     if (existing) throw new DuplicateMemoError(input.memoNumber);
     await db.runAsync(
-      'INSERT INTO memos (id, memo_number, memo_type_id, memo_date, recipient_organization, subject, body, linked_case_id, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
+      'INSERT INTO memos (id, memo_number, memo_type_id, memo_date, recipient_organization, subject, body, linked_case_id, status, created_by, created_at, updated_at, doc_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
       [
         id,
         input.memoNumber,
@@ -106,6 +109,7 @@ export async function insertMemo(
         s.userId,
         now,
         now,
+        input.meta ? serializeMemoMeta(input.meta) : null,
       ]
     );
   });
__SCD_PATCH_C__
apply_patch "$BK/c.diff" || die "تعذر تطبيق تعديلات الخدمات."
grep -q "doc_meta" src/services/memos.service.ts && grep -q "parseMemoMeta(m.doc_meta)" src/services/memo-export.service.ts || die "فحص ربط الخدمات فشل."
run_tests tests/memo-doc-schema.test.ts tests/memo-template.test.ts tests/case-scope.test.ts tests/reports.test.ts || die "فشلت الاختبارات بعد ربط الخدمات."
ok "المرحلة 3 اجتازت الاختبار"

# ───────────────────────── المرحلة 4: واجهة إنشاء المستند والمعاينة ─────────────────────────
step "المرحلة 4/5: خيار (برقية/مذكرة) + الحقول + معاينة الورقة"
cat > "$BK/d.diff" <<'__SCD_PATCH_D__'
diff --git a/package.json b/package.json
index e02585e..f727648 100644
--- a/package.json
+++ b/package.json
@@ -70,6 +70,7 @@
     "test:persons-schema": "tsx --tsconfig tests/tsconfig.json --test tests/persons-schema.test.ts",
     "test:detainees-service": "tsx --tsconfig tests/tsconfig.json --test tests/detainees-service.test.ts",
     "test:detainees-movements": "tsx --tsconfig tests/tsconfig.json --test tests/detainees-movements.test.ts",
+    "test:memo-template": "tsx --tsconfig tests/tsconfig.json --test tests/memo-doc-schema.test.ts tests/memo-template.test.ts tests/memo-layout.test.ts tests/export-formats.test.ts",
     "typecheck": "tsc --noEmit",
     "preflight": "node scripts/preflight-build.mjs",
     "test:all": "tsx --tsconfig tests/tsconfig.json --test tests/*.test.ts",
diff --git a/src/app/(tabs)/memos.tsx b/src/app/(tabs)/memos.tsx
index 003dc8f..a83cc9b 100644
--- a/src/app/(tabs)/memos.tsx
+++ b/src/app/(tabs)/memos.tsx
@@ -13,6 +13,11 @@ import { Colors, Palette, Type, tint } from '@/constants/theme';
 import { ROW } from '@/constants/rtl';
 import { Identity } from '@/constants/identity';
 import { EMBLEM_PNG_DATA_URI, EMBLEM_ASPECT } from '@/modules/memos/emblem-assets';
+// SECURECASEDESK_DOC_TEMPLATE: نوع المستند (برقية/مذكرة) وحقول المراسلة والتوقيعات وجدول التتبع.
+import {
+  DOC_KINDS, DEFAULT_CLOSING, MAX_SIGNATORIES, defaultSignatory, docKindLabel, linesToList, parseMemoMeta,
+  type DocKind, type MemoMeta,
+} from '@/modules/memos/memo-meta';
 import { useAuth } from '@/context/AuthContext';
 import { can } from '@/security/permissions';
 import { ForbiddenError, type Session } from '@/security/guard';
@@ -65,6 +70,7 @@ const MemoCard = React.memo(function MemoCard({ item, typeName, caseNumber, inde
         </View>
         <Text style={[Type.h2, { color: Colors.textPrimary, textAlign: 'right', marginTop: 2 }]} numberOfLines={2}>{item.subject}</Text>
         <View style={{ flexDirection: ROW, flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
+          <Pill label={docKindLabel(parseMemoMeta(item.doc_meta).kind)} color={Palette.gold} icon={parseMemoMeta(item.doc_meta).kind === 'cable' ? Send : FileText} />
           <Pill label={typeName} color={Palette.purple} icon={Tag} />
           {caseNumber ? <Pill label={'قضية ' + caseNumber} color={Palette.blue} icon={Link2} /> : null}
         </View>
@@ -81,16 +87,53 @@ const MemoCard = React.memo(function MemoCard({ item, typeName, caseNumber, inde
   );
 });
 
-/* ───────────── ورقة الخطاب الرسمي ───────────── */
+/* ───────────── ورقة البرقية / المذكرة الرسمية ───────────── */
+// تحاكي النموذج الرسمي: ترويسة ثلاثية، خط فاصل، عنوان + مربع السرية والمرجع، من/إلى/مكرر، النص، الختام، التوقيعات، جدول التتبع.
+const TRACK_GROUPS: { t: string; subs: string[] }[] = [
+  { t: 'الوقت', subs: ['استلام', 'إرسال'] },
+  { t: 'الرقم', subs: ['المرسل', 'المستلم'] },
+  { t: 'التاريخ', subs: [] },
+  { t: 'استلام البرقية لدى العمليات', subs: ['الوقت', 'التاريخ', 'التوقيع'] },
+];
+
+function TrackingTable() {
+  return (
+    <View style={L.trk}>
+      <View style={{ flexDirection: ROW }}>
+        {TRACK_GROUPS.map((g) => (
+          <View key={g.t} style={{ flex: Math.max(1, g.subs.length) }}>
+            <View style={[L.tc, g.subs.length === 0 ? { flex: 1 } : null]}><Text style={L.tcText}>{g.t}</Text></View>
+            {g.subs.length > 0 ? (
+              <View style={{ flexDirection: ROW }}>
+                {g.subs.map((x) => <View key={x} style={[L.tc, { flex: 1 }]}><Text style={L.tcText}>{x}</Text></View>)}
+              </View>
+            ) : null}
+          </View>
+        ))}
+      </View>
+      <View style={{ flexDirection: ROW }}>
+        {Array.from({ length: 8 }).map((_, i) => <View key={i} style={[L.tc, { flex: 1, height: 28 }]} />)}
+      </View>
+    </View>
+  );
+}
+
 function LetterPaper({ memo, typeName, caseNumber }: { memo: MemoItem; typeName: string; caseNumber: string | null }) {
-  void typeName; // النوع لا يظهر في الورقة الرسمية (يبقى في المعلومات).
+  void typeName; // التصنيف لا يظهر في الورقة الرسمية (يبقى في المعلومات).
+  const meta = parseMemoMeta(memo.doc_meta);
   const d = new Date(memo.memo_date);
   const dateText = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + 'م';
+  const rows: { label: string; value: string }[] = [
+    ...(meta.from ? [{ label: 'من', value: meta.from }] : []),
+    ...(memo.recipient_organization ? [{ label: 'إلى', value: memo.recipient_organization }] : []),
+    ...meta.cc.map((c) => ({ label: 'مكرر', value: c })),
+    ...meta.copyTo.map((c) => ({ label: 'نسخة إلى', value: c })),
+  ];
   return (
     <View style={L.paper}>
       <View style={{ flexDirection: ROW, alignItems: 'flex-start', paddingTop: 16 }}>
         <View style={L.hdSide}>
-          {[Identity.republic, Identity.ministry, Identity.criminalDept, Identity.governorateFull].map((t) => (
+          {Identity.docHeaderLines.map((t) => (
             <Text key={t} style={L.hdOrg}>{t}</Text>
           ))}
         </View>
@@ -99,26 +142,47 @@ function LetterPaper({ memo, typeName, caseNumber }: { memo: MemoItem; typeName:
           <Image source={{ uri: EMBLEM_PNG_DATA_URI }} style={{ width: 84, height: 84 / EMBLEM_ASPECT, marginTop: 4 }} resizeMode="contain" />
         </View>
         <View style={[L.hdSide, { paddingTop: 10 }]}>
-          <Text style={L.hdMeta}>رقم : {memo.memo_number}</Text>
+          <Text style={L.hdMeta}>الرقم : {memo.memo_number}</Text>
           <Text style={L.hdMeta}>التاريخ : {dateText}</Text>
         </View>
       </View>
       <View style={L.rule} />
 
-      <Text style={L.rcpt}>الأخوة / {memo.recipient_organization}</Text>
-      <Text style={L.rcpt}>المحترم</Text>
-      <Text style={L.greet}>تحية طيبة ... وبعد :-</Text>
-      <Text style={L.subject}>الموضوع : {memo.subject}</Text>
+      <View style={{ flexDirection: ROW, alignItems: 'center', marginTop: 8 }}>
+        <View style={{ flex: 1 }} />
+        <Text style={L.docTitle}>({docKindLabel(meta.kind)})</Text>
+        <View style={[L.box, { flex: 1 }]}>
+          <Text style={L.boxText} numberOfLines={1}>درجة السرية / {meta.secrecy}</Text>
+          <Text style={L.boxText} numberOfLines={1}>المرجع / {meta.reference}</Text>
+        </View>
+      </View>
+
+      <View style={{ marginTop: 10 }}>
+        {rows.map((r, i) => (
+          <Text key={r.label + i} style={L.fieldRow}><Text style={L.fieldLabel}>{r.label} / </Text>{r.value}</Text>
+        ))}
+      </View>
+      {meta.kind === 'memo' ? <Text style={L.subject}>الموضوع : {memo.subject}</Text> : null}
       {caseNumber ? <Text style={L.lineValue}>مرتبطة بالقضية رقم : {caseNumber}</Text> : null}
 
-      <Text style={L.body}>{memo.body || 'لا يوجد نص مُدخل لهذه المذكرة.'}</Text>
-      <Text style={L.greet}>وتقبلوا خالص تحياتنا ،،،</Text>
+      <Text style={L.body}>{memo.body || ''}</Text>
+      {meta.closing ? <Text style={L.greet}>{meta.closing}</Text> : null}
 
-      <View style={L.signBox}>
-        <Text style={L.signTitle}>{Identity.memoDirectorTitle}</Text>
-        <Text style={L.signTitle}>{Identity.memoDirectorName}</Text>
-        <View style={{ height: 70 }} />
-      </View>
+      {meta.signatories.length > 0 ? (
+        <View style={L.signRow}>
+          {[0, 1].map((i) => {
+            const sg = meta.signatories[i];
+            return (
+              <View key={i} style={L.signBox}>
+                {sg ? <Text style={L.signTitle}>{sg.title}</Text> : null}
+                {sg ? <Text style={L.signTitle}>{sg.name}</Text> : null}
+                <View style={{ height: 70 }} />
+              </View>
+            );
+          })}
+        </View>
+      ) : null}
+      {meta.tracking ? <TrackingTable /> : null}
     </View>
   );
 }
@@ -230,7 +294,8 @@ function MemoDetails({ item, session, typeName, caseNumber, isOwner, canManage,
             <Card accent={look.color}>
               <View style={{ flexDirection: ROW, flexWrap: 'wrap', rowGap: 12, columnGap: 12 }}>
                 <MetaItem icon={Stamp} label="رقم المذكرة" value={item.memo_number} />
-                <MetaItem icon={Tag} label="نوع المذكرة" value={typeName} />
+                <MetaItem icon={FileText} label="نوع المستند" value={docKindLabel(parseMemoMeta(item.doc_meta).kind)} />
+                <MetaItem icon={Tag} label="التصنيف" value={typeName} />
                 <MetaItem icon={CalendarDays} label="تاريخ المذكرة" value={fmtDateLong(item.memo_date)} />
                 <MetaItem icon={Building2} label="الجهة المرسل إليها" value={item.recipient_organization} />
                 <MetaItem icon={Link2} label="القضية المرتبطة" value={caseNumber ?? 'غير مرتبطة'} />
@@ -296,6 +361,19 @@ export default function MemosScreen() {
   const [body, setBody] = useState('');
   const [selectedType, setSelectedType] = useState<MemoTypeItem | null>(null);
   const [selectedCase, setSelectedCase] = useState<CaseOption | null>(null);
+  // SECURECASEDESK_DOC_TEMPLATE: نوع المستند وحقول المراسلة والتوقيعات وجدول التتبع
+  const [docKind, setDocKind] = useState<DocKind>('memo');
+  const [fromText, setFromText] = useState('');
+  const [ccText, setCcText] = useState('');
+  const [copyToText, setCopyToText] = useState('');
+  const [secrecy, setSecrecy] = useState('');
+  const [reference, setReference] = useState('');
+  const [closing, setClosing] = useState(DEFAULT_CLOSING.memo);
+  const [sig1Title, setSig1Title] = useState(defaultSignatory().title);
+  const [sig1Name, setSig1Name] = useState(defaultSignatory().name);
+  const [sig2Title, setSig2Title] = useState('');
+  const [sig2Name, setSig2Name] = useState('');
+  const [tracking, setTracking] = useState(false);
 
   const today = new Date();
   const [dayStr, setDayStr] = useState(String(today.getDate()));
@@ -367,6 +445,9 @@ export default function MemosScreen() {
     setSelectedType(null);
     setSelectedCase(null);
     setPrefillNote(null);
+    setDocKind('memo'); setFromText(''); setCcText(''); setCopyToText(''); setSecrecy(''); setReference('');
+    setClosing(DEFAULT_CLOSING.memo); setSig1Title(defaultSignatory().title); setSig1Name(defaultSignatory().name);
+    setSig2Title(''); setSig2Name(''); setTracking(false);
     const now = new Date();
     setDayStr(String(now.getDate()));
     setMonthStr(String(now.getMonth() + 1));
@@ -404,6 +485,14 @@ export default function MemosScreen() {
     setModalVisible(true);
   }, [pendingPrefill, memoTypes, caseOptions, loading]);
 
+  // تبديل النوع: يُبدَّل الختام والتتبع إلى الافتراضي الجديد فقط إن لم يغيّرهما المستخدم يدوياً.
+  const changeDocKind = (k: DocKind) => {
+    if (k === docKind) return;
+    if (closing.trim() === DEFAULT_CLOSING[docKind] || closing.trim() === '') setClosing(DEFAULT_CLOSING[k]);
+    setTracking(k === 'cable');
+    setDocKind(k);
+  };
+
   const buildMemoDateTimestamp = (): number | null => {
     const day = parseInt(dayStr, 10);
     const month = parseInt(monthStr, 10);
@@ -434,6 +523,13 @@ export default function MemosScreen() {
       return;
     }
     placeholderAck.current = false;
+    const meta: MemoMeta = {
+      kind: docKind, from: fromText, cc: linesToList(ccText), copyTo: linesToList(copyToText),
+      secrecy, reference, closing,
+      signatories: [{ title: sig1Title, name: sig1Name }, { title: sig2Title, name: sig2Name }]
+        .filter((x) => x.title.trim() || x.name.trim()).slice(0, MAX_SIGNATORIES),
+      tracking,
+    };
     setSaving(true);
     try {
       await insertMemo(session, {
@@ -444,6 +540,7 @@ export default function MemosScreen() {
         subject: trimmedSubject,
         body,
         linkedCaseId: selectedCase?.id ?? null,
+        meta,
       });
       setModalVisible(false); resetForm(); await loadMemos();
     } catch (error) {
@@ -604,7 +701,7 @@ export default function MemosScreen() {
       />
 
       {/* نافذة إضافة مذكرة */}
-      <Sheet visible={modalVisible} onClose={closeForm} title="تسجيل مذكرة جديدة" subtitle="الحقول المعلّمة بنجمة إلزامية"
+      <Sheet visible={modalVisible} onClose={closeForm} title="تسجيل برقية / مذكرة جديدة" subtitle="الحقول المعلّمة بنجمة إلزامية"
         footer={<>
           <Btn label="حفظ المذكرة" icon={Check} onPress={handleSaveMemo} loading={saving} style={{ flex: 1 }} />
           <Btn label="إلغاء" variant="ghost" onPress={closeForm} disabled={saving} />
@@ -615,8 +712,12 @@ export default function MemosScreen() {
             <Text style={[Type.body, { color: Palette.gold, flex: 1, textAlign: 'right', fontFamily: 'Cairo_600SemiBold' }]}>{prefillNote}</Text>
           </View>
         ) : null}
-        <Field label="رقم المذكرة *" value={memoNumber} onChangeText={setMemoNumber} editable={!saving} placeholder="مثال: 2025/001" />
-        <SelectField label="نوع المذكرة *" value={selectedType?.name} placeholder="اختر نوع المذكرة" onPress={() => setTypePickerVisible(true)} disabled={saving} />
+        <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>نوع المستند *</Text>
+        <View style={{ marginHorizontal: -18, marginBottom: 14 }}>
+          <FilterChips options={DOC_KINDS.map((k) => ({ key: k.key, label: k.label, color: Palette.gold }))} value={docKind} onChange={changeDocKind} />
+        </View>
+        <Field label="رقم المستند *" value={memoNumber} onChangeText={setMemoNumber} editable={!saving} placeholder="مثال: 2025/001" />
+        <SelectField label="التصنيف *" value={selectedType?.name} placeholder="اختر تصنيف المستند" onPress={() => setTypePickerVisible(true)} disabled={saving} />
 
         <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>تاريخ المذكرة *</Text>
         <View style={{ flexDirection: ROW, gap: 8, marginBottom: 14 }}>
@@ -628,14 +729,30 @@ export default function MemosScreen() {
             value={yearStr} onChangeText={setYearStr} maxLength={4} editable={!saving} />
         </View>
 
-        <Field label="الجهة المرسل إليها *" value={recipientOrg} onChangeText={setRecipientOrg} editable={!saving} />
-        <Field label="الموضوع *" value={subject} onChangeText={setSubject} editable={!saving} />
-        <Field label="نص المذكرة" value={body} onChangeText={setBody} editable={!saving} multiline style={{ height: 140 }} />
+        <Field label="من" value={fromText} onChangeText={setFromText} editable={!saving} placeholder="الجهة المرسِلة" />
+        <Field label="إلى (الجهة المرسل إليها) *" value={recipientOrg} onChangeText={setRecipientOrg} editable={!saving} />
+        <Field label="مكرر (كل جهة في سطر)" value={ccText} onChangeText={setCcText} editable={!saving} multiline style={{ height: 80 }} />
+        <Field label="نسخة إلى (كل جهة في سطر)" value={copyToText} onChangeText={setCopyToText} editable={!saving} multiline style={{ height: 80 }} />
+        <Field label="درجة السرية" value={secrecy} onChangeText={setSecrecy} editable={!saving} />
+        <Field label="المرجع" value={reference} onChangeText={setReference} editable={!saving} />
+        <Field label={docKind === 'memo' ? 'الموضوع *' : 'الموضوع * (للسجل والبحث، ولا يُطبع في البرقية)'} value={subject} onChangeText={setSubject} editable={!saving} />
+        <Field label={'نص ال' + docKindLabel(docKind)} value={body} onChangeText={setBody} editable={!saving} multiline style={{ height: 140 }} />
+        <Field label="العبارة الختامية" value={closing} onChangeText={setClosing} editable={!saving} />
+        <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>التوقيعات (الأول يمين الورقة والثاني يسارها)</Text>
+        <Field label="التوقيع الأول: المسمى" value={sig1Title} onChangeText={setSig1Title} editable={!saving} />
+        <Field label="التوقيع الأول: الاسم" value={sig1Name} onChangeText={setSig1Name} editable={!saving} />
+        <Field label="التوقيع الثاني: المسمى (اختياري)" value={sig2Title} onChangeText={setSig2Title} editable={!saving} />
+        <Field label="التوقيع الثاني: الاسم (اختياري)" value={sig2Name} onChangeText={setSig2Name} editable={!saving} />
+        <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>جدول تتبع الإرسال والاستلام</Text>
+        <View style={{ marginHorizontal: -18, marginBottom: 14 }}>
+          <FilterChips options={[{ key: 'on', label: 'يُطبع الجدول', color: Palette.green }, { key: 'off', label: 'بدون جدول', color: Palette.gold }]}
+            value={tracking ? 'on' : 'off'} onChange={(k) => setTracking(k === 'on')} />
+        </View>
         <SelectField label="ربط بقضية" value={selectedCase ? selectedCase.case_number + ' - ' + selectedCase.title : null} placeholder="ربط بقضية (اختياري)" onPress={() => { void loadCaseOptions(); setCasePickerVisible(true); }} disabled={saving} />
       </Sheet>
 
       {/* نافذة اختيار نوع المذكرة */}
-      <Sheet visible={typePickerVisible} onClose={() => setTypePickerVisible(false)} title="اختر نوع المذكرة">
+      <Sheet visible={typePickerVisible} onClose={() => setTypePickerVisible(false)} title="اختر تصنيف المستند">
         <View style={{ gap: 8 }}>
           {memoTypes.map((t) => {
             const on = selectedType?.id === t.id;
@@ -713,6 +830,15 @@ const L = StyleSheet.create({
   lineValue: { marginTop: 4, fontFamily: 'Cairo_500Medium', fontSize: 13, lineHeight: 22, color: INK, textAlign: 'right' },
   subject: { marginTop: 10, fontFamily: 'Cairo_800ExtraBold', fontSize: 15, lineHeight: 26, color: INK, textAlign: 'right', textDecorationLine: 'underline' },
   body: { marginTop: 12, fontFamily: 'Cairo_500Medium', fontSize: 15, lineHeight: 30, color: INK, textAlign: 'right' },
-  signBox: { marginTop: 18, width: 170, alignItems: 'center', alignSelf: 'flex-end' },
+  docTitle: { flex: 1.2, fontFamily: 'Cairo_800ExtraBold', fontSize: 18, lineHeight: 30, color: INK, textAlign: 'center' },
+  box: { borderWidth: 2, borderColor: '#222', paddingVertical: 4, paddingHorizontal: 8 },
+  boxText: { fontFamily: 'Cairo_700Bold', fontSize: 11, lineHeight: 20, color: INK, textAlign: 'right' },
+  fieldRow: { fontFamily: 'Cairo_500Medium', fontSize: 13, lineHeight: 24, color: INK, textAlign: 'right' },
+  fieldLabel: { fontFamily: 'Cairo_800ExtraBold', fontSize: 13.5, color: INK },
+  signRow: { flexDirection: ROW, marginTop: 18 },
+  signBox: { flex: 1, alignItems: 'center' },
+  trk: { marginTop: 14, borderTopWidth: 0.5, borderRightWidth: 0.5, borderColor: '#222' },
+  tc: { borderLeftWidth: 0.5, borderBottomWidth: 0.5, borderColor: '#222', alignItems: 'center', justifyContent: 'center', paddingVertical: 4 },
+  tcText: { fontFamily: 'Cairo_700Bold', fontSize: 9, lineHeight: 15, color: INK, textAlign: 'center' },
   signTitle: { fontFamily: 'Cairo_700Bold', fontSize: 14, lineHeight: 24, color: INK, textAlign: 'center' },
 });
__SCD_PATCH_D__
apply_patch "$BK/d.diff" || die "تعذر تطبيق تعديلات واجهة المذكرات."
run_tests tests/rtl-static.test.ts tests/arabic-documents.test.ts tests/memo-template.test.ts || die "فشلت اختبارات الواجهة (RTL/عربي)."
ok "المرحلة 4 اجتازت الاختبار"

# ───────────────────────── المرحلة 5: الفحص النهائي ─────────────────────────
step "المرحلة 5/5: الفحص النهائي"
run_tests tests/memo-doc-schema.test.ts tests/memo-template.test.ts tests/memo-layout.test.ts tests/export-formats.test.ts tests/rtl-static.test.ts tests/sync-readiness.test.ts tests/attachments.test.ts tests/reports-export.test.ts || die "فشل الفحص النهائي للاختبارات."
if [ "$TSC_BASE" -ge 0 ]; then
  printf "فحص TypeScript بعد التعديل...\n"
  TSC_NOW=$(npx tsc --noEmit 2>&1 | tee "$BK/tsc.log" | grep -c "error TS")
  printf "أخطاء TypeScript: قبل=$TSC_BASE بعد=$TSC_NOW\n"
  if [ "$TSC_NOW" -gt "$TSC_BASE" ]; then grep "error TS" "$BK/tsc.log" | head -15; die "زادت أخطاء TypeScript."; fi
fi
ok "كل المراحل نجحت"

printf "\n${G}══════════ تم التثبيت ══════════${N}\n"
cat <<'__SCD_DONE__'
التالي:
  1) ارفع للمستودع:   git add -A && git commit -m "قالب البرقية/المذكرة الرسمي" && git push
  2) ابنِ APK / EXE كالمعتاد (GitHub Actions).
  3) على الجهاز: المذكرات ← + ← اختر «برقية» ← عبّئ الحقول ← احفظ ← افتح المستند ← طباعة (معاينة) ← حفظ PDF.
  للتراجع الكامل لاحقاً: انسخ الملفات من مجلد النسخة الاحتياطية .backup-doc-template-* فوق أماكنها.
__SCD_DONE__
