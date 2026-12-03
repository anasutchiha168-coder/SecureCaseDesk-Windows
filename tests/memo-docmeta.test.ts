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
