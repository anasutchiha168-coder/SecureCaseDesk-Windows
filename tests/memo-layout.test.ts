// تخطيط المذكرة الرسمية: التوقيع لا ينفصل عن الخاتمة وآخر فقرة، والمذكرة المتوسطة تُضغط لتبقى في صفحة واحدة.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMemoHtml, memoFitLevel, estimateMemoLines, splitMemoBody, MEMO_LINE_CAPACITY, type MemoPrintInput } from '../src/modules/memos/memo-document';

const base: MemoPrintInput = { memoNumber: '2026/001', memoDate: new Date(2026, 11, 3).getTime(), typeName: 'عام',
  recipient: 'مدير إدارة التحقيقات', subject: 'تنظيم ومتابعة سير العمل اليومي', body: 'نص', caseNumber: '5868', status: 'مسودة' };
const para = 'نؤكد على ضرورة متابعة سير العمل اليومي والاهتمام بإنجاز القضايا المحالة إلى القسم والعمل على تحديث بياناتها أولاً بأول.';

describe('تخطيط المذكرة — التوقيع مع الخاتمة', () => {
  test('الخاتمة والتوقيع داخل كتلة .fin واحدة لا تنكسر، وآخر فقرة قبلها مباشرة', () => {
    const h = renderMemoHtml({ ...base, body: 'فقرة أولى\n\nفقرة أخيرة' });
    assert.ok(/\.fin \{[^}]*break-inside: avoid/.test(h));
    assert.ok(/\.tail \{[^}]*break-after: avoid/.test(h));
    const i = h.indexOf('class="fin"');
    assert.ok(i > 0 && h.indexOf('وتقبلوا خالص تحياتنا') > i && h.indexOf('محمد المدومي') > h.indexOf('وتقبلوا خالص تحياتنا'));
    assert.ok(h.indexOf('فقرة أخيرة') < i && h.indexOf('فقرة أخيرة') > h.indexOf('class="end"'));
  });
  test('التذييل ثابت خارج التدفق فلا يدفع المحتوى لصفحة جديدة', () => {
    const h = renderMemoHtml(base);
    assert.ok(/\.foot \{[^}]*position: fixed/.test(h));
    assert.ok(h.indexOf('class="foot"') < h.indexOf('<table class="wrap">'));
  });
});

describe('تخطيط المذكرة — مستوى الضغط', () => {
  test('مذكرة قصيرة بلا ضغط، ومتوسطة تُضغط تدريجياً، وطويلة جداً بترقيم طبيعي', () => {
    const mk = (n: number) => ({ ...base, body: Array.from({ length: n }, () => 'سطر قصير').join('\n') });
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c0)), 0);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c0 + 1)), 1);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c1 + 1)), 2);
    assert.equal(memoFitLevel(mk(MEMO_LINE_CAPACITY.c2 + 1)), 0);
  });
  test('المذكرة المرجعية (التي كان توقيعها ينزل وحده) تُصنَّف ضمن مستوى ضغط', () => {
    const body = [para + ' ' + para, 'كما نؤكد على رفع تقرير دوري يوضح مستوى الإنجاز والمعوقات التي تواجه سير العمل واتخاذ الإجراءات اللازمة.', 'شاكرين لكم حسن تعاونكم.', 'وتقبلوا خالص التحية والتقدير.'].join('\n\n');
    assert.ok(memoFitLevel({ ...base, body }) >= 1);
    assert.ok(renderMemoHtml({ ...base, body }).includes('<body class="c'));
  });
  test('الأسطر الفارغة تُحسب في التقدير', () => {
    assert.ok(estimateMemoLines({ ...base, body: 'أ\n\n\nب' }) >= 4);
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
