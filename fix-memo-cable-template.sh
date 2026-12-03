#!/usr/bin/env bash
# تعديل قالب المستندات الرسمية: برقية + مذكرة (ترويسة، عنوان ديناميكي، من/إلى/مكرر، توقيعات، جدول تتبع) — SecureCaseDesk
# التشغيل من جذر المشروع:   bash fix-memo-cable-template.sh
set -euo pipefail

for f in src/modules/memos/memo-document.ts src/database/db.ts src/services/memos.service.ts "src/app/(tabs)/memos.tsx" src/constants/identity.ts; do
  [ -f "$f" ] || { echo "✗ لم أجد $f — شغّل السكربت من جذر المشروع (SecureCaseDesk-Windows)." >&2; exit 1; }
done
command -v python3 >/dev/null 2>&1 || { echo "✗ python3 غير موجود" >&2; exit 1; }

if grep -q "SECURECASEDESK_MEMO_DOCMETA" src/database/db.ts; then
  echo "ℹ التعديل مطبّق مسبقاً — لا شيء لفعله."; exit 0
fi

BK=".backup-memo-cable-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BK"
for f in src/modules/memos/memo-document.ts src/database/db.ts src/services/memos.service.ts src/services/memo-export.service.ts "src/app/(tabs)/memos.tsx" src/constants/identity.ts tests/export-formats.test.ts tests/memo-layout.test.ts; do
  [ -f "$f" ] && cp --parents "$f" "$BK/" || true
done
echo "✓ نسخة احتياطية في: $BK"

# 1) تعديل الملفات الموجودة (كل-أو-لا-شيء: إن تغيّر أي ملف عن المتوقع يتوقف دون تعديل أي شيء)
cat > "$BK/patch.py" <<'PY_EOF'
#!/usr/bin/env python3
# يطبّق تعديلات البرقية/المذكرة على ملفات موجودة. كل-أو-لا-شيء: لا يُكتب أي ملف إلا إذا نجحت كل التعديلات.
import sys, io
def rd(p): return open(p, encoding='utf-8').read()
out = {}
def patch(path, pairs):
    s = out.get(path) or rd(path)
    for old, new in pairs:
        if old not in s:
            sys.exit('✗ لم أجد النص المتوقع في ' + path + ':\n   ' + old[:80].replace('\n', '↵') + '\n  (الملف تغيّر عن النسخة المتوقعة — لم يُعدَّل أي ملف)')
        s = s.replace(old, new, 1)
    out[path] = s

patch('src/constants/identity.ts', [(
"  memoDirectorTitle: 'مدير البحث الجنائي',",
"  // سطرا الترويسة اليمنى الثالث والرابع كما في النموذج الرسمي للبرقية.\n  orgLine3: 'إدارة عام أمن م/ حجة',\n  orgLine4: 'المباحث الجنائية م/ حجة',\n  memoDirectorTitle: 'مدير البحث الجنائي / حجة',")])

patch('src/database/db.ts', [(
"""      FOREIGN KEY (linked_case_id) REFERENCES cases(id)
    );
  `);

  // ===== المرحلة 5""",
"""      FOREIGN KEY (linked_case_id) REFERENCES cases(id)
    );
  `);

  // SECURECASEDESK_MEMO_DOCMETA: عمود اختياري واحد لبيانات البرقية/المذكرة (JSON). إضافة فقط، بلا حذف ولا تعديل للبيانات الحالية.
  const memoColumns = await database.getAllAsync<{ name: string }>('PRAGMA table_info(memos)');
  if (!memoColumns.some((c) => c.name === 'doc_meta')) {
    await database.execAsync('ALTER TABLE memos ADD COLUMN doc_meta TEXT;');
  }

  // ===== المرحلة 5""")])

patch('src/services/memos.service.ts', [
("  linked_case_id: string | null;\n  status: string;\n  created_by: string;\n  created_at: number;\n  updated_at: number;\n}",
 "  linked_case_id: string | null;\n  status: string;\n  created_by: string;\n  created_at: number;\n  updated_at: number;\n  doc_meta?: string | null; // SECURECASEDESK_MEMO_DOCMETA: JSON (النوع: برقية/مذكرة، من، مكرر، ...)\n}"),
("  linkedCaseId: string | null;\n}",
 "  linkedCaseId: string | null;\n  docMeta?: string | null;\n}"),
("linked_case_id, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',",
 "linked_case_id, status, created_by, created_at, updated_at, doc_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',"),
("        now,\n        now,\n      ]", "        now,\n        now,\n        input.docMeta ?? null,\n      ]"),
])

patch('src/services/memo-export.service.ts', [
("body: string | null; linked_case_id: string | null; status: string; type_name: string | null;\n  }>(",
 "body: string | null; linked_case_id: string | null; status: string; type_name: string | null; doc_meta: string | null;\n  }>("),
("            t.name AS type_name\n", "            t.name AS type_name, m.doc_meta AS doc_meta\n"),
("subject: m.subject, body: m.body, caseNumber, status: m.status,\n    },", "subject: m.subject, body: m.body, caseNumber, status: m.status, docMeta: m.doc_meta,\n    },"),
])

patch('tests/export-formats.test.ts', [
("'إدارة البحث الجنائي', 'محافظة حجة',", "'إدارة عام أمن م/ حجة', 'المباحث الجنائية م/ حجة',"),
("'size: A4 portrait', 'class=\"frame\"'", "'size: A4 portrait', 'class=\"rule\"', '(مذكرة)'"),
])

TSX = 'src/app/(tabs)/memos.tsx'
s = rd(TSX)
END_MARK = "/* ───────────── تصدير المذكرة: PDF / حفظ / طباعة ───────────── */"
if 'function LetterPaper(' not in s or END_MARK not in s:
    sys.exit('✗ لم أجد ورقة الخطاب في memos.tsx — لم يُعدَّل أي ملف')
NEW_LETTER = r'''function LetterPaper({ memo, typeName, caseNumber }: { memo: MemoItem; typeName: string; caseNumber: string | null }) {
  void typeName; // النوع (التصنيف) لا يظهر في الورقة الرسمية (يبقى في المعلومات).
  const meta = parseDocMeta(memo.doc_meta);
  const isCable = meta.kind === 'برقية';
  const d = new Date(memo.memo_date);
  const dateText = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + 'م';
  const closing = meta.closing || DEFAULT_CLOSING[meta.kind];
  const fieldRow = (label: string, value: string, key: string) => (
    <View key={key} style={L.fdRow}>
      <Text style={L.fdLabel}>{label}</Text>
      <Text style={[L.fdValue, value ? null : L.fdEmpty]}>{value}</Text>
    </View>
  );
  const trkCell = (t: string, flex: number, extra?: object) => (
    <View style={[L.trkCell, { flex }, extra]}><Text style={L.trkTxt}>{t}</Text></View>
  );
  return (
    <View style={L.paper}>
      <View style={{ flexDirection: ROW, alignItems: 'flex-start', paddingTop: 16 }}>
        <View style={L.hdSide}>
          {[Identity.republic, Identity.ministry, Identity.orgLine3, Identity.orgLine4].map((t, i) => (
            <Text key={t} style={[L.hdOrg, i < 2 ? { fontSize: 13 } : null]}>{t}</Text>
          ))}
        </View>
        <View style={L.hdMid}>
          <Text style={L.hdBism}>{Identity.bismillah}</Text>
          <Image source={{ uri: EMBLEM_PNG_DATA_URI }} style={{ width: 84, height: 84 / EMBLEM_ASPECT, marginTop: 4 }} resizeMode="contain" />
        </View>
        <View style={[L.hdSide, { paddingTop: 10 }]}>
          <Text style={L.hdMeta}>رقم : {memo.memo_number}</Text>
          <Text style={L.hdMeta}>التاريخ : {dateText}</Text>
        </View>
      </View>
      <View style={L.rule} />

      <View style={{ flexDirection: ROW, alignItems: 'center', marginTop: 8 }}>
        <View style={{ flex: 1 }} />
        <Text style={L.docTitle}>({meta.kind})</Text>
        <View style={[L.secBox, { flex: 1 }]}>
          <Text style={L.secTxt}>درجة السرية / {meta.secrecy}</Text>
          <Text style={L.secTxt}>المرجع / {meta.reference}</Text>
        </View>
      </View>

      {isCable ? (
        <View style={{ marginTop: 10 }}>
          {fieldRow('من /', meta.from, 'from')}
          {fieldRow('إلى /', memo.recipient_organization, 'to')}
          {meta.cc.map((c, i) => fieldRow('مكرر /', c, 'cc' + i))}
        </View>
      ) : (
        <>
          {meta.from || meta.cc.length ? (
            <View style={{ marginTop: 10 }}>
              {meta.from ? fieldRow('من /', meta.from, 'from') : null}
              {meta.cc.map((c, i) => fieldRow('مكرر /', c, 'cc' + i))}
            </View>
          ) : null}
          <Text style={L.rcpt}>الأخوة / {memo.recipient_organization}</Text>
          <Text style={L.rcpt}>المحترم</Text>
          <Text style={L.greet}>تحية طيبة ... وبعد :-</Text>
          <Text style={L.subject}>الموضوع : {memo.subject}</Text>
        </>
      )}
      {caseNumber ? <Text style={L.lineValue}>مرتبطة بالقضية رقم : {caseNumber}</Text> : null}

      <Text style={L.body}>{memo.body || 'لا يوجد نص مُدخل لهذا المستند.'}</Text>
      <Text style={L.greet}>{closing}</Text>

      <View style={{ flexDirection: ROW, marginTop: 14 }}>
        <View style={L.signCol}>
          <Text style={L.signTitle}>{Identity.memoDirectorTitle}</Text>
          <Text style={L.signTitle}>{Identity.memoDirectorName}</Text>
          <View style={{ height: 70 }} />
        </View>
        <View style={L.signCol}>
          {meta.signer2Title || meta.signer2Name ? (
            <>
              <Text style={L.signTitle}>{meta.signer2Title}</Text>
              <Text style={L.signTitle}>{meta.signer2Name}</Text>
              <View style={{ height: 70 }} />
            </>
          ) : null}
        </View>
      </View>

      {isCable ? (
        <View style={L.trk}>
          <View style={{ flexDirection: ROW }}>
            {trkCell('الوقت', 2)}{trkCell('الرقم', 2)}{trkCell('التاريخ', 1)}{trkCell('استلام البرقية لدى العمليات', 3)}
          </View>
          <View style={{ flexDirection: ROW }}>
            {trkCell('استلام', 1)}{trkCell('إرسال', 1)}{trkCell('المرسل', 1)}{trkCell('المستلم', 1)}{trkCell('', 1)}
            {trkCell('الوقت', 1)}{trkCell('التاريخ', 1)}{trkCell('التوقيع', 1)}
          </View>
          <View style={{ flexDirection: ROW }}>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <React.Fragment key={'f' + i}>{trkCell('', 1, { height: 26 })}</React.Fragment>)}
          </View>
        </View>
      ) : null}
    </View>
  );
}

'''
s = s[:s.index('function LetterPaper(')] + NEW_LETTER + s[s.index(END_MARK):]
out[TSX] = s
patch(TSX, [
("import { ChainInput } from '@/components/ui/Kit';",
 "import { ChainInput, FilterChips } from '@/components/ui/Kit';\nimport { parseDocMeta, serializeDocMeta, ccFromText, MEMO_DOC_KINDS, DEFAULT_CLOSING, type MemoDocKind } from '@/modules/memos/memo-meta';"),
("          <Pill label={typeName} color={Palette.purple} icon={Tag} />",
 "          <Pill label={parseDocMeta(item.doc_meta).kind} color={Palette.cyan} icon={FileText} />\n          <Pill label={typeName} color={Palette.purple} icon={Tag} />"),
("  signBox: { marginTop: 18, width: 170, alignItems: 'center', alignSelf: 'flex-end' },",
"""  signBox: { marginTop: 18, width: 170, alignItems: 'center', alignSelf: 'flex-end' },
  docTitle: { flex: 1, fontFamily: 'Cairo_800ExtraBold', fontSize: 20, lineHeight: 32, color: INK, textAlign: 'center' },
  secBox: { borderWidth: 1.2, borderColor: '#111', paddingHorizontal: 8, paddingVertical: 4 },
  secTxt: { fontFamily: 'Cairo_700Bold', fontSize: 11, lineHeight: 20, color: INK, textAlign: 'right' },
  fdRow: { flexDirection: ROW, alignItems: 'flex-start', marginTop: 2 },
  fdLabel: { width: 54, fontFamily: 'Cairo_800ExtraBold', fontSize: 13, lineHeight: 24, color: INK, textAlign: 'right' },
  fdValue: { flex: 1, fontFamily: 'Cairo_700Bold', fontSize: 13, lineHeight: 24, color: INK, textAlign: 'right' },
  fdEmpty: { borderBottomWidth: 1, borderStyle: 'dotted', borderColor: '#555', height: 24 },
  signCol: { flex: 1, alignItems: 'center' },
  trk: { marginTop: 18, borderWidth: 0.8, borderColor: '#222' },
  trkCell: { borderWidth: 0.5, borderColor: '#222', alignItems: 'center', justifyContent: 'center', paddingVertical: 3, minHeight: 22 },
  trkTxt: { fontFamily: 'Cairo_700Bold', fontSize: 8.5, color: INK, textAlign: 'center' },"""),
("  const [selectedType, setSelectedType] = useState<MemoTypeItem | null>(null);",
"""  const [selectedType, setSelectedType] = useState<MemoTypeItem | null>(null);
  // SECURECASEDESK_MEMO_DOCMETA: نوع المستند (برقية/مذكرة) وحقوله الإضافية
  const [docKind, setDocKind] = useState<MemoDocKind>('مذكرة');
  const [fromParty, setFromParty] = useState('');
  const [ccText, setCcText] = useState('');
  const [closingText, setClosingText] = useState('');
  const [secrecy, setSecrecy] = useState('');
  const [reference, setReference] = useState('');
  const [signer2Title, setSigner2Title] = useState('');
  const [signer2Name, setSigner2Name] = useState('');"""),
("    setBody('');\n    setSelectedType(null);\n    setSelectedCase(null);",
 "    setBody('');\n    setDocKind('مذكرة'); setFromParty(''); setCcText(''); setClosingText('');\n    setSecrecy(''); setReference(''); setSigner2Title(''); setSigner2Name('');\n    setSelectedType(null);\n    setSelectedCase(null);"),
("        linkedCaseId: selectedCase?.id ?? null,\n      });",
"""        linkedCaseId: selectedCase?.id ?? null,
        docMeta: serializeDocMeta({
          kind: docKind, from: fromParty, cc: ccFromText(ccText), closing: closingText,
          secrecy, reference, signer2Title, signer2Name,
        }),
      });"""),
("""        <Field label="رقم المذكرة *" value={memoNumber}""",
"""        <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>نوع المستند *</Text>
        <View style={{ marginHorizontal: -18, marginBottom: 14 }}>
          <FilterChips<MemoDocKind> options={MEMO_DOC_KINDS.map((k) => ({ key: k, label: k, color: Palette.cyan }))} value={docKind} onChange={(k) => { if (!saving) setDocKind(k); }} />
        </View>
        <Field label="رقم المذكرة *" value={memoNumber}"""),
("""        <Field label="الجهة المرسل إليها *" value={recipientOrg} onChangeText={setRecipientOrg} editable={!saving} />
        <Field label="الموضوع *" value={subject} onChangeText={setSubject} editable={!saving} />
        <Field label="نص المذكرة" value={body} onChangeText={setBody} editable={!saving} multiline style={{ height: 140 }} />""",
"""        <Field label="من" value={fromParty} onChangeText={setFromParty} editable={!saving} />
        <Field label={docKind === 'برقية' ? 'إلى (الجهة المرسل إليها) *' : 'الجهة المرسل إليها *'} value={recipientOrg} onChangeText={setRecipientOrg} editable={!saving} />
        <Field label="مكرر (جهة في كل سطر)" value={ccText} onChangeText={setCcText} editable={!saving} multiline style={{ height: 80 }} />
        <Field label="الموضوع *" value={subject} onChangeText={setSubject} editable={!saving} />
        <Field label={docKind === 'برقية' ? 'نص البرقية' : 'نص المذكرة'} value={body} onChangeText={setBody} editable={!saving} multiline style={{ height: 140 }} />
        <Field label={'العبارة الختامية (فارغ = ' + DEFAULT_CLOSING[docKind].replace(/[ ،]+$/, '') + ')'} value={closingText} onChangeText={setClosingText} editable={!saving} />
        <Field label="درجة السرية" value={secrecy} onChangeText={setSecrecy} editable={!saving} />
        <Field label="المرجع" value={reference} onChangeText={setReference} editable={!saving} />
        <Field label="موقّع ثانٍ — المنصب (اختياري)" value={signer2Title} onChangeText={setSigner2Title} editable={!saving} />
        <Field label="موقّع ثانٍ — الاسم (اختياري)" value={signer2Name} onChangeText={setSigner2Name} editable={!saving} />"""),
])

for path, text in out.items():
    open(path, 'w', encoding='utf-8', newline='\n').write(text)
print('✓ عُدّل ' + str(len(out)) + ' ملفات')
PY_EOF
python3 "$BK/patch.py"

# 2) الملفات الجديدة / المستبدلة
mkdir -p src/modules/memos tests
cat > src/modules/memos/memo-meta.ts <<'TS_EOF'
// SECURECASEDESK_MEMO_DOCMETA
// بيانات المستند الإضافية (برقية / مذكرة): تُخزَّن كنص JSON في عمود واحد اختياري memos.doc_meta
// حتى لا تتغير بقية أعمدة الجدول. دوال صرفة بلا React Native ليُختبر في Node.

export type MemoDocKind = 'برقية' | 'مذكرة';
export const MEMO_DOC_KINDS: readonly MemoDocKind[] = ['برقية', 'مذكرة'];
export const DEFAULT_DOC_KIND: MemoDocKind = 'مذكرة';

export interface MemoDocMeta {
  kind: MemoDocKind;
  from: string;        // من:
  cc: string[];        // مكرر: (سطر لكل جهة)
  closing: string;     // العبارة الختامية (فارغ = الافتراضية حسب النوع)
  secrecy: string;     // درجة السرية
  reference: string;   // المرجع
  signer2Title: string; // منصب الموقّع الثاني (اختياري)
  signer2Name: string;  // اسم الموقّع الثاني (اختياري)
}

export const EMPTY_DOC_META: MemoDocMeta = {
  kind: DEFAULT_DOC_KIND, from: '', cc: [], closing: '', secrecy: '', reference: '', signer2Title: '', signer2Name: '',
};

export const DEFAULT_CLOSING: Record<MemoDocKind, string> = {
  'برقية': 'مرسل للتنفيذ ،،،',
  'مذكرة': 'وتقبلوا خالص تحياتنا ،،،',
};

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// قراءة آمنة: أي قيمة تالفة أو قديمة (null) ترجع إلى الافتراضي «مذكرة» دون أي خطأ.
export function parseDocMeta(raw: string | null | undefined): MemoDocMeta {
  if (!raw) return { ...EMPTY_DOC_META, cc: [] };
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (!o || typeof o !== 'object') return { ...EMPTY_DOC_META, cc: [] };
    const kind: MemoDocKind = o.kind === 'برقية' ? 'برقية' : 'مذكرة';
    const cc = Array.isArray(o.cc) ? o.cc.map((x) => str(x)).filter(Boolean).slice(0, 8) : [];
    return {
      kind, from: str(o.from), cc, closing: str(o.closing, 200), secrecy: str(o.secrecy, 100),
      reference: str(o.reference, 100), signer2Title: str(o.signer2Title, 120), signer2Name: str(o.signer2Name, 120),
    };
  } catch {
    return { ...EMPTY_DOC_META, cc: [] };
  }
}

export function serializeDocMeta(m: Partial<MemoDocMeta>): string {
  const clean: MemoDocMeta = {
    kind: m.kind === 'برقية' ? 'برقية' : 'مذكرة',
    from: str(m.from), cc: (m.cc ?? []).map((x) => str(x)).filter(Boolean).slice(0, 8),
    closing: str(m.closing, 200), secrecy: str(m.secrecy, 100), reference: str(m.reference, 100),
    signer2Title: str(m.signer2Title, 120), signer2Name: str(m.signer2Name, 120),
  };
  return JSON.stringify(clean);
}

// «مكرر» في النموذج: سطر لكل جهة. تحويل النص متعدد الأسطر من الحقل إلى قائمة.
export const ccFromText = (t: string): string[] => String(t || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 8);
export const ccToText = (cc: string[]): string => (cc || []).join('\n');
TS_EOF
cat > src/modules/memos/memo-document.ts <<'TS_EOF'
// SECURECASEDESK_MEMO_PRINT
// SECURECASEDESK_MEMO_TEMPLATE
// يبني المستند الرسمي (برقية أو مذكرة) بصيغة HTML (A4 عمودي، عربي RTL) للمعاينة والطباعة وPDF.
// قالب واحد يستخدمه APK وEXE. دالة صرفة بلا React Native فتُختبر في Node.
// التصميم مطابق للنموذج الرسمي للبرقية: ترويسة ثلاثية (الجهة يميناً | البسملة والشعار وسطاً | الرقم والتاريخ يساراً)،
// خط فاصل، ثم عنوان المستند في الوسط ومربع درجة السرية والمرجع يساراً، ثم من/إلى/مكرر، فالنص والعبارة الختامية،
// فالتوقيعات (مساحة فارغة للتوقيع والختم)، وأسفل الصفحة جدول تتبع الإرسال والاستلام (للبرقية).

import { Identity } from '../../constants/identity';
import { escapeHtml as h } from '../reports/reports-format';
import { EMBLEM_SVG_DATA_URI } from './emblem-assets';
import { parseDocMeta, DEFAULT_CLOSING, type MemoDocMeta, type MemoDocKind } from './memo-meta';

export interface MemoPrintInput {
  memoNumber: string;
  memoDate: number;
  typeName: string;
  recipient: string;
  subject: string;
  body: string | null;
  caseNumber: string | null;
  status: string;
  /** نص JSON من memos.doc_meta (أو null للمذكرات القديمة فتُعامل كمذكرة). */
  docMeta?: string | null;
}

const CSS = `
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { direction: rtl; text-align: right; font-family: 'Traditional Arabic','Noto Naskh Arabic','Noto Sans Arabic','Droid Arabic Naskh','Sakkal Majalla','Cairo','Tahoma','Arial',sans-serif; font-size: 14pt; color: #111; line-height: 1.8; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.wrap { width: 100%; border-collapse: collapse; }
.wrap > thead > tr > td { height: 11mm; padding: 0; }
.wrap > tfoot > tr > td { height: 14mm; padding: 0; }
.wrap > tbody > tr > td { padding: 0 15mm; vertical-align: top; }
.sheet { display: flex; flex-direction: column; min-height: 262mm; }
.hd { width: 100%; border-collapse: collapse; table-layout: fixed; }
.hd td { vertical-align: top; padding: 0; }
.hd .r { width: 36%; text-align: center; font-weight: 700; line-height: 1.5; }
.hd .r .l1 { font-size: 16pt; line-height: 1.45; }
.hd .r .l2 { font-size: 15pt; line-height: 1.45; }
.hd .r .l3, .hd .r .l4 { font-size: 10.5pt; line-height: 1.45; }
.hd .c { width: 28%; text-align: center; }
.hd .l { width: 36%; text-align: right; font-weight: 700; font-size: 11pt; line-height: 1.8; padding-top: 6mm; padding-right: 8mm; }
.hd .l div { white-space: nowrap; }
.bism { font-size: 11pt; font-weight: 700; line-height: 1.4; }
.emblem { display: block; margin: 1.5mm auto 0; width: 28mm; height: auto; }
.rule { border-top: 2.4pt double #111; height: 0; margin: 3mm 0 0; }
.tt { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 3mm; }
.tt td { vertical-align: middle; padding: 0; }
.tt .tr0 { width: 30%; }
.tt .tc { width: 40%; text-align: center; }
.tt .tl { width: 30%; }
.ttl { font-size: 20pt; font-weight: 700; line-height: 1.5; }
.box { border: 1.2pt solid #111; outline: 0.6pt solid #111; outline-offset: 1pt; padding: 1.5mm 3mm; font-weight: 700; font-size: 11.5pt; line-height: 1.9; min-height: 17mm; }
.box .v { font-weight: 400; }
.fd { width: 100%; border-collapse: collapse; margin-top: 4mm; }
.fd td { vertical-align: top; padding: 0.6mm 0; font-weight: 700; font-size: 13pt; line-height: 1.7; }
.fd .lb { width: 17mm; white-space: nowrap; }
.fd .vl.empty { border-bottom: 1pt dotted #555; height: 8mm; }
.rcpt { margin-top: 6mm; font-weight: 700; font-size: 15pt; line-height: 1.7; }
.rcpt .pre { display: inline-block; }
.rcpt .hon { display: block; font-size: 14pt; }
.greet { margin-top: 4mm; text-align: center; font-weight: 700; font-size: 13.5pt; }
.subj { margin-top: 5mm; font-weight: 700; font-size: 14.5pt; text-decoration: underline; text-underline-offset: 3pt; }
.ref { margin-top: 2mm; font-size: 12pt; }
.body { margin-top: 6mm; white-space: pre-wrap; text-align: justify; font-size: 14pt; line-height: 2; orphans: 3; widows: 3; }
/* آخر فقرة من النص (.tail) + الخاتمة + التوقيعات (.fin) تبقى معاً: لا تنزل الخاتمة أو التوقيع وحدهما إلى صفحة جديدة. */
.end { break-after: avoid; page-break-after: avoid; }
.end .body { margin-top: 0 !important; }
.tail { break-after: avoid; page-break-after: avoid; }
.tail.keep { break-inside: avoid; page-break-inside: avoid; }
.fin { break-inside: avoid; page-break-inside: avoid; }
.close { margin-top: 6mm; text-align: center; font-weight: 700; font-size: 14pt; break-after: avoid; page-break-after: avoid; }
.sg { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 6mm; break-inside: avoid; page-break-inside: avoid; }
.sg td { width: 50%; vertical-align: top; text-align: center; padding: 0 3mm; }
.sg .t { font-weight: 700; font-size: 13.5pt; line-height: 1.7; }
.sg .n { font-weight: 700; font-size: 14pt; line-height: 1.7; }
.sg .space { height: 26mm; }
/* جدول التتبع أسفل الصفحة (يلتصق بأسفل الصفحة الأخيرة، ولا ينفصل عن التوقيعات) */
.track { margin-top: auto; padding-top: 6mm; break-inside: avoid; page-break-inside: avoid; }
.trk { width: 100%; border-collapse: collapse; table-layout: fixed; }
.trk th, .trk td { border: 1pt solid #222; text-align: center; font-size: 10.5pt; font-weight: 700; line-height: 1.4; padding: 1mm 0.5mm; }
.trk tr.fill td { height: 9mm; padding: 0; }
/* التذييل ثابت أسفل الصفحة في كل صفحة (خارج التدفق) فلا يدفع محتوى المستند لصفحة جديدة. */
.foot { position: fixed; left: 8mm; right: 8mm; bottom: 5mm; text-align: center; font-size: 8pt; line-height: 1.4; color: #777; }
/* مستوى ضغط 1: تقليص المسافات فقط لتتسع المذكرة في صفحة واحدة. */
body.c1 .rcpt { margin-top: 4mm; }
body.c1 .greet { margin-top: 3mm; }
body.c1 .subj { margin-top: 3mm; }
body.c1 .fd { margin-top: 3mm; }
body.c1 .body { margin-top: 4mm; font-size: 13.5pt; line-height: 1.8; }
body.c1 .close { margin-top: 4mm; }
body.c1 .sg { margin-top: 4mm; }
body.c1 .sg .space { height: 18mm; }
body.c1 .track { padding-top: 4mm; }
/* مستوى ضغط 2: خط أصغر قليلاً (يبقى مقروءاً) عندما لا يكفي المستوى 1. */
body.c2 .emblem { width: 22mm; }
body.c2 .hd .l { padding-top: 3mm; }
body.c2 .ttl { font-size: 17pt; line-height: 1.3; }
body.c2 .box { min-height: 13mm; line-height: 1.6; }
body.c2 .fd td { font-size: 12pt; line-height: 1.5; }
body.c2 .fd .vl.empty { height: 6mm; }
body.c2 .rcpt { margin-top: 3mm; font-size: 14pt; line-height: 1.5; }
body.c2 .rcpt .hon { font-size: 13pt; }
body.c2 .greet { margin-top: 2mm; font-size: 12.5pt; }
body.c2 .subj { margin-top: 2mm; font-size: 13.5pt; }
body.c2 .body { margin-top: 3mm; font-size: 12.5pt; line-height: 1.65; }
body.c2 .close { margin-top: 3mm; font-size: 13pt; }
body.c2 .sg { margin-top: 3mm; }
body.c2 .sg .space { height: 13mm; }
body.c2 .track { padding-top: 3mm; }
body.c2 .trk th, body.c2 .trk td { font-size: 9.5pt; }
body.c2 .trk tr.fill td { height: 7mm; }
`;

const arDate = (ts: number) => {
  const d = new Date(ts);
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
};

// تقدير ارتفاع المستند بوحدة «سطر نص عادي» لاختيار مستوى الضغط قبل الطباعة (دالة صرفة، لا تعتمد على المتصفح).
// الهدف: المستند الذي يتجاوز الصفحة بقليل تُضغط مسافاته لتبقى في صفحة واحدة بدل أن ينزل التوقيع وحده.
const CHARS_PER_LINE = 80; // تقدير متحفّظ لعدد الأحرف في سطر النص بعرض 180mm وخط 14pt (مُقاس من مذكرة فعلية ≈ 90)
// أقصى أسطر نص تتسع في صفحة واحدة لكل مستوى، لكل نوع (مُعايَرة بطباعة فعلية في Chromium، مع هامش سطر).
export const MEMO_LINE_CAPACITY: Record<MemoDocKind, { c0: number; c1: number; c2: number }> = {
  'برقية': { c0: 8, c1: 12, c2: 17 },
  'مذكرة': { c0: 9, c1: 12, c2: 17 },
};

export function estimateMemoLines(m: MemoPrintInput): number {
  const meta = parseDocMeta(m.docMeta);
  const paras = String(m.body || '').split('\n');
  let lines = 0;
  for (const p of paras) lines += Math.max(1, Math.ceil(p.length / CHARS_PER_LINE));
  lines += Math.max(0, Math.ceil((m.subject.length + 9) / 55) - 1);
  lines += Math.max(0, Math.ceil((m.recipient.length + 9) / 45) - 1);
  lines += Math.max(0, Math.ceil((meta.from.length + 6) / 55) - 1);
  for (const c of meta.cc) lines += Math.max(1, Math.ceil((c.length + 8) / 55));
  return lines;
}

export type MemoFitLevel = 0 | 1 | 2;
export function memoFitLevel(m: MemoPrintInput): MemoFitLevel {
  const cap = MEMO_LINE_CAPACITY[parseDocMeta(m.docMeta).kind];
  const n = estimateMemoLines(m);
  if (n <= cap.c0) return 0;
  if (n <= cap.c1) return 1;
  if (n <= cap.c2) return 2;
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

const fdRow = (label: string, value: string) =>
  '<tr><td class="lb">' + h(label) + '</td><td class="vl' + (value ? '' : ' empty') + '">' + h(value) + '</td></tr>';

// جدول متابعة إرسال واستلام البرقية (فارغ للتعبئة والتوثيق يدوياً). أول عمود في RTL هو الأيمن.
function trackingTable(): string {
  const th = (t: string, extra = '') => '<th' + extra + '>' + t + '</th>';
  return '<div class="track"><table class="trk">' +
    '<tr>' + th('الوقت', ' colspan="2"') + th('الرقم', ' colspan="2"') + th('التاريخ', ' rowspan="2"') + th('استلام البرقية لدى العمليات', ' colspan="3"') + '</tr>' +
    '<tr>' + th('استلام') + th('إرسال') + th('المرسل') + th('المستلم') + th('الوقت') + th('التاريخ') + th('التوقيع') + '</tr>' +
    '<tr class="fill">' + '<td></td>'.repeat(8) + '</tr>' +
    '</table></div>';
}

export function renderMemoHtml(m: MemoPrintInput, opts?: { fitLevel?: MemoFitLevel }): string {
  const meta: MemoDocMeta = parseDocMeta(m.docMeta);
  const isCable = meta.kind === 'برقية';
  const lvl = opts?.fitLevel ?? memoFitLevel(m);
  const { main: bodyMain, gaps, tail: bodyTail } = splitMemoBody(m.body);
  const bodyGaps = '<div class="body">&#8203;</div>'.repeat(gaps);
  const closing = meta.closing || DEFAULT_CLOSING[meta.kind];

  // من / إلى / مكرر: البرقية تعرضها دائماً (فارغ = سطر منقّط للتعبئة)، والمذكرة تعرض «من» و«مكرر» عند وجودهما فقط.
  let fields = '';
  if (isCable) {
    fields = '<table class="fd">' + fdRow('من /', meta.from) + fdRow('إلى /', m.recipient) +
      meta.cc.map((c) => fdRow('مكرر /', c)).join('') + '</table>';
  } else if (meta.from || meta.cc.length) {
    fields = '<table class="fd">' + (meta.from ? fdRow('من /', meta.from) : '') +
      meta.cc.map((c) => fdRow('مكرر /', c)).join('') + '</table>';
  }

  const addressee = isCable ? '' :
    '<div class="rcpt"><span class="pre">الأخوة / ' + h(m.recipient) + '</span><span class="hon">المحترم</span></div>' +
    '<div class="greet">تحية طيبة ... وبعد :-</div>' +
    '<div class="subj">الموضوع : ' + h(m.subject) + '</div>';

  const sign2 = meta.signer2Title || meta.signer2Name
    ? '<div class="t">' + h(meta.signer2Title) + '</div><div class="n">' + h(meta.signer2Name) + '</div><div class="space"></div>'
    : '';

  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>' + h(meta.kind + ' ' + m.memoNumber) + '</title><style>' + CSS + '</style></head><body' + (lvl ? ' class="c' + lvl + '"' : '') + '>' +
    '<div class="foot">' + h(Identity.appName + ' ' + Identity.appVersion) + ' — وثيقة رسمية سرية — ' + h(m.memoNumber) + '</div>' +
    '<table class="wrap"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td><div class="sheet">' +
    // الترويسة: العمود الأول في RTL هو الأيمن.
    '<table class="hd"><tr>' +
    '<td class="r"><div class="l1">' + h(Identity.republic) + '</div><div class="l2">' + h(Identity.ministry) + '</div>' +
    '<div class="l3">' + h(Identity.orgLine3) + '</div><div class="l4">' + h(Identity.orgLine4) + '</div></td>' +
    '<td class="c"><div class="bism">' + h(Identity.bismillah) + '</div>' +
    '<img class="emblem" alt="" src="' + EMBLEM_SVG_DATA_URI + '"/></td>' +
    '<td class="l"><div>رقم : <bdi>' + h(m.memoNumber) + '</bdi></div>' +
    '<div>التاريخ : <bdi>' + h(arDate(m.memoDate)) + 'م</bdi></div></td>' +
    '</tr></table>' +
    '<div class="rule"></div>' +
    // العنوان (ديناميكي حسب النوع) في الوسط، ومربع درجة السرية والمرجع يساراً.
    '<table class="tt"><tr><td class="tr0"></td><td class="tc"><div class="ttl">(' + h(meta.kind) + ')</div></td>' +
    '<td class="tl"><div class="box"><div>درجة السرية / <span class="v">' + h(meta.secrecy) + '</span></div>' +
    '<div>المرجع / <span class="v">' + h(meta.reference) + '</span></div></div></td></tr></table>' +
    fields + addressee +
    (m.caseNumber ? '<div class="ref">مرتبطة بالقضية رقم : <bdi>' + h(m.caseNumber) + '</bdi></div>' : '') +
    '<div class="body">' + h(bodyMain) + '</div>' + bodyGaps +
    '<div class="end"><div class="body tail' + (bodyTail.length <= 320 ? ' keep' : '') + '">' + h(bodyTail) + '</div>' +
    '<div class="fin"><div class="close">' + h(closing) + '</div>' +
    '<table class="sg"><tr><td><div class="t">' + h(Identity.memoDirectorTitle) + '</div>' +
    '<div class="n">' + h(Identity.memoDirectorName) + '</div><div class="space"></div></td>' +
    '<td>' + sign2 + '</td></tr></table></div></div>' +
    (isCable ? trackingTable() : '') +
    '</div></td></tr></tbody></table></body></html>';
}

// اسم ملف آمن: أحرف عربية/لاتينية/أرقام فقط.
export function memoPdfFileName(memoNumber: string): string {
  const base = String(memoNumber).replace(/[^؀-ۿa-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'memo';
  return 'memo_' + base + '.pdf';
}
TS_EOF
cat > tests/memo-layout.test.ts <<'TS_EOF'
// تخطيط المستند الرسمي: التوقيع لا ينفصل عن الخاتمة وآخر فقرة، والمستند المتوسط يُضغط ليبقى في صفحة واحدة.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMemoHtml, memoFitLevel, estimateMemoLines, splitMemoBody, MEMO_LINE_CAPACITY, type MemoPrintInput } from '../src/modules/memos/memo-document';
import { serializeDocMeta, type MemoDocKind } from '../src/modules/memos/memo-meta';

const base: MemoPrintInput = { memoNumber: '2026/001', memoDate: new Date(2026, 11, 3).getTime(), typeName: 'عام',
  recipient: 'مدير إدارة التحقيقات', subject: 'تنظيم ومتابعة سير العمل اليومي', body: 'نص', caseNumber: '5868', status: 'مسودة' };
const para = 'نؤكد على ضرورة متابعة سير العمل اليومي والاهتمام بإنجاز القضايا المحالة إلى القسم والعمل على تحديث بياناتها أولاً بأول.';
const withKind = (kind: MemoDocKind, extra: Partial<MemoPrintInput> = {}): MemoPrintInput => ({ ...base, ...extra, docMeta: serializeDocMeta({ kind }) });

describe('تخطيط المستند — التوقيع مع الخاتمة', () => {
  test('الخاتمة والتوقيعات داخل كتلة .fin واحدة لا تنكسر، وآخر فقرة قبلها مباشرة', () => {
    for (const kind of ['مذكرة', 'برقية'] as const) {
      const h = renderMemoHtml(withKind(kind, { body: 'فقرة أولى\n\nفقرة أخيرة' }));
      assert.ok(/\.fin \{[^}]*break-inside: avoid/.test(h));
      assert.ok(/\.tail \{[^}]*break-after: avoid/.test(h));
      const i = h.indexOf('class="fin"');
      assert.ok(i > 0 && h.indexOf('محمد المدومي') > i);
      assert.ok(h.indexOf('فقرة أخيرة') < i && h.indexOf('فقرة أخيرة') > h.indexOf('class="end"'));
    }
  });
  test('التذييل ثابت خارج التدفق فلا يدفع المحتوى لصفحة جديدة', () => {
    const h = renderMemoHtml(base);
    assert.ok(/\.foot \{[^}]*position: fixed/.test(h));
    assert.ok(h.indexOf('class="foot"') < h.indexOf('<table class="wrap">'));
  });
});

describe('تخطيط المستند — مستوى الضغط', () => {
  test('قصير بلا ضغط، ومتوسط يُضغط تدريجياً، وطويل جداً بترقيم طبيعي (لكل نوع)', () => {
    for (const kind of ['مذكرة', 'برقية'] as const) {
      const cap = MEMO_LINE_CAPACITY[kind];
      const mk = (n: number) => withKind(kind, { body: Array.from({ length: n }, () => 'سطر قصير').join('\n') });
      const extra = estimateMemoLines(mk(0)) - 1; // أسطر الموضوع/الجهة المقدّرة إن وُجدت
      void extra;
      assert.equal(memoFitLevel(mk(cap.c0)), 0);
      assert.equal(memoFitLevel(mk(cap.c0 + 1)), 1);
      assert.equal(memoFitLevel(mk(cap.c1 + 1)), 2);
      assert.equal(memoFitLevel(mk(cap.c2 + 1)), 0);
    }
  });
  test('المذكرة المرجعية (التي كان توقيعها ينزل وحده) تُصنَّف ضمن مستوى ضغط', () => {
    const body = [para + ' ' + para, 'كما نؤكد على رفع تقرير دوري يوضح مستوى الإنجاز والمعوقات التي تواجه سير العمل واتخاذ الإجراءات اللازمة.', 'شاكرين لكم حسن تعاونكم.', 'وتقبلوا خالص التحية والتقدير.'].join('\n\n');
    assert.ok(memoFitLevel({ ...base, body }) >= 1);
    assert.ok(renderMemoHtml({ ...base, body }).includes('<body class="c'));
  });
  test('الأسطر الفارغة وسطور «مكرر» تُحسب في التقدير', () => {
    assert.ok(estimateMemoLines({ ...base, body: 'أ\n\n\nب' }) >= 4);
    const a = estimateMemoLines({ ...base, docMeta: serializeDocMeta({ kind: 'برقية' }) });
    const b = estimateMemoLines({ ...base, docMeta: serializeDocMeta({ kind: 'برقية', cc: ['جهة 1', 'جهة 2'] }) });
    assert.equal(b - a, 2);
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
TS_EOF
cat > tests/memo-docmeta.test.ts <<'TS_EOF'
// قالب البرقية والمذكرة الرسمي: العنوان الديناميكي، من/إلى/مكرر، التوقيعات، وجدول التتبع.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMemoHtml, type MemoPrintInput } from '../src/modules/memos/memo-document';
import { parseDocMeta, serializeDocMeta, ccFromText, ccToText, DEFAULT_CLOSING } from '../src/modules/memos/memo-meta';

const base: MemoPrintInput = { memoNumber: '2026/009', memoDate: new Date(2026, 11, 3).getTime(), typeName: 'عام',
  recipient: 'مدير أمن منطقة الشرفين', subject: 'ضبط وإحضار', body: 'يتم سرعة ضبط وإيصال المطلوبين.', caseNumber: null, status: 'مسودة' };
const cable = (m: Record<string, unknown> = {}): MemoPrintInput => ({ ...base, docMeta: serializeDocMeta({ kind: 'برقية', ...m }) });

describe('بيانات المستند (doc_meta)', () => {
  test('المذكرات القديمة (بلا doc_meta) أو التالفة تُعامل كمذكرة بلا أخطاء', () => {
    for (const raw of [null, undefined, '', 'not json', '[]', '{"kind":"غير معروف"}']) assert.equal(parseDocMeta(raw as string).kind, 'مذكرة');
  });
  test('التسلسل والقراءة يحفظان الحقول وينظّفان الفراغات', () => {
    const m = parseDocMeta(serializeDocMeta({ kind: 'برقية', from: '  مدير الأمن ', cc: ['أ', '', ' ب '], secrecy: 'سري', signer2Title: 'مدير أمن المحافظة' }));
    assert.deepEqual([m.kind, m.from, m.cc, m.secrecy, m.signer2Title], ['برقية', 'مدير الأمن', ['أ', 'ب'], 'سري', 'مدير أمن المحافظة']);
    assert.deepEqual(ccFromText('أ\n\n ب \n'), ['أ', 'ب']);
    assert.equal(ccToText(['أ', 'ب']), 'أ\nب');
  });
});

describe('قالب البرقية', () => {
  test('العنوان (برقية) والترويسة بالمسميات الرسمية بالترتيب نفسه', () => {
    const h = renderMemoHtml(cable());
    assert.ok(h.includes('(برقية)') && !h.includes('(مذكرة)'));
    const order = ['الجمهورية اليمنية', 'وزارة الداخلية', 'إدارة عام أمن م/ حجة', 'المباحث الجنائية م/ حجة'].map((t) => h.indexOf(t));
    assert.ok(order.every((i) => i > 0) && order.every((v, i) => i === 0 || v > order[i - 1]));
    assert.ok(!h.includes('إدارة البحث الجنائي'));
    assert.ok(h.includes('بسم الله الرحمن الرحيم') && h.includes('data:image/svg+xml;base64,'));
  });
  test('مربع درجة السرية والمرجع، ومن/إلى/مكرر مرتبطة بالبيانات', () => {
    const h = renderMemoHtml(cable({ from: 'مدير أمن المحافظة', cc: ['مدير القيادة والسيطرة', 'مدير عام المباحث'], secrecy: 'سري للغاية', reference: 'م/55' }));
    for (const t of ['درجة السرية /', 'المرجع /', 'سري للغاية', 'م/55', 'من /', 'مدير أمن المحافظة', 'إلى /', 'مدير أمن منطقة الشرفين', 'مدير القيادة والسيطرة', 'مدير عام المباحث']) assert.ok(h.includes(t), t);
    assert.equal(h.split('مكرر /').length - 1, 2);
  });
  test('بلا نص تجريبي ثابت، والعبارة الختامية الافتراضية «مرسل للتنفيذ» أو المخصصة', () => {
    assert.ok(renderMemoHtml(cable()).includes('مرسل للتنفيذ'));
    assert.ok(renderMemoHtml(cable({ closing: 'للعلم والاطلاع' })).includes('للعلم والاطلاع'));
    assert.equal(DEFAULT_CLOSING['برقية'].startsWith('مرسل للتنفيذ'), true);
    assert.ok(!renderMemoHtml({ ...cable(), body: '' }).includes('يتم سرعة'));
  });
  test('جدول التتبع بكل أعمدته الرسمية', () => {
    const h = renderMemoHtml(cable());
    for (const t of ['class="trk"', 'الوقت', 'الرقم', 'التاريخ', 'استلام', 'إرسال', 'المرسل', 'المستلم', 'استلام البرقية لدى العمليات', 'التوقيع']) assert.ok(h.includes(t), t);
    assert.ok(h.indexOf('class="track"') > h.indexOf('class="fin"'));
  });
  test('التوقيعات: مدير البحث الجنائي / حجة ومحمد المدومي، وموقّع ثانٍ اختياري بلا توقيع أو ختم وهمي', () => {
    const h = renderMemoHtml(cable({ signer2Title: 'مدير أمن المحافظة', signer2Name: 'عميد/ فلان' }));
    for (const t of ['مدير البحث الجنائي / حجة', 'محمد المدومي', 'مدير أمن المحافظة', 'عميد/ فلان']) assert.ok(h.includes(t), t);
    assert.ok(/class="space"/.test(h) && !/<img[^>]*(sign|stamp)/i.test(h));
    assert.equal((renderMemoHtml(cable()).match(/class="space"/g) ?? []).length, 1);
  });
  test('هروب HTML في كل الحقول الجديدة', () => {
    const h = renderMemoHtml(cable({ from: '<b>x</b>', cc: ['<i>y</i>'], secrecy: '<u>', reference: '"q"' }));
    assert.ok(!h.includes('<b>x') && !h.includes('<i>y') && h.includes('&lt;b&gt;x&lt;/b&gt;'));
  });
});

describe('قالب المذكرة', () => {
  test('العنوان (مذكرة) ولا جدول تتبع، وصيغة الخطاب المعتادة محفوظة', () => {
    const h = renderMemoHtml({ ...base, docMeta: serializeDocMeta({ kind: 'مذكرة' }) });
    assert.ok(h.includes('(مذكرة)') && !h.includes('(برقية)') && !h.includes('class="trk"'));
    for (const t of ['الأخوة / مدير أمن منطقة الشرفين', 'المحترم', 'تحية طيبة', 'الموضوع : ضبط وإحضار', 'وتقبلوا خالص تحياتنا']) assert.ok(h.includes(t), t);
  });
  test('«من» و«مكرر» تظهران في المذكرة عند تعبئتهما فقط', () => {
    assert.ok(!renderMemoHtml(base).includes('من /'));
    const h = renderMemoHtml({ ...base, docMeta: serializeDocMeta({ kind: 'مذكرة', from: 'قسم التحقيق', cc: ['الأرشيف'] }) });
    assert.ok(h.includes('من /') && h.includes('قسم التحقيق') && h.includes('مكرر /') && h.includes('الأرشيف'));
  });
});
TS_EOF
echo "✓ تم: القالب الجديد + نوع المستند في النموذج + الاختبارات"

if [ -d node_modules ] && command -v npx >/dev/null 2>&1; then
  echo "… تشغيل الاختبارات"
  npx tsx --tsconfig tests/tsconfig.json --test tests/memo-layout.test.ts tests/memo-docmeta.test.ts tests/export-formats.test.ts
else
  echo "ℹ شغّل: npm install ثم: npx tsx --tsconfig tests/tsconfig.json --test tests/memo-layout.test.ts tests/memo-docmeta.test.ts"
fi
echo "✓ انتهى. أعد بناء التطبيق (APK/EXE) ثم أنشئ برقية ومذكرة وعاين الطباعة."
