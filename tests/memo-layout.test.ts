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
