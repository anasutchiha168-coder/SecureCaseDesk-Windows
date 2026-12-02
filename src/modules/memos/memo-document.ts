// SECURECASEDESK_MEMO_PRINT
// SECURECASEDESK_MEMO_TEMPLATE
// يبني المذكرة الرسمية بصيغة HTML (A4 عمودي، عربي RTL) للتحويل إلى PDF أو للطباعة المباشرة.
// قالب واحد يستخدمه APK وEXE (المعاينة/الطباعة/PDF). دالة صرفة بلا React Native ليُختبر في Node.
// التصميم: ترويسة ثلاثية (الجهة يميناً | البسملة والشعار وسطاً | الرقم والتاريخ يساراً) ثم خط فاصل،
// ثم الجهة الموجّه إليها والتحية والموضوع والنص والخاتمة، ثم التوقيع والختم (مساحة فارغة للنسخة المعتمدة).

import { Identity } from '../../constants/identity';
import { escapeHtml as h } from '../reports/reports-format';
import { EMBLEM_SVG_DATA_URI } from './emblem-assets';

export interface MemoPrintInput {
  memoNumber: string;
  memoDate: number;
  typeName: string;
  recipient: string;
  subject: string;
  body: string | null;
  caseNumber: string | null;
  status: string;
}

const CSS = `
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { direction: rtl; text-align: right; font-family: 'Traditional Arabic','Noto Naskh Arabic','Noto Sans Arabic','Droid Arabic Naskh','Sakkal Majalla','Cairo','Tahoma','Arial',sans-serif; font-size: 14pt; color: #111; line-height: 1.85; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.frame { position: fixed; top: 8mm; bottom: 8mm; left: 8mm; right: 8mm; border: 0.6pt solid #333; pointer-events: none; }
.wrap { width: 100%; border-collapse: collapse; }
.wrap > thead > tr > td, .wrap > tfoot > tr > td { height: 17mm; padding: 0; }
.wrap > tbody > tr > td { padding: 0 17mm; vertical-align: top; }
.hd { width: 100%; border-collapse: collapse; table-layout: fixed; }
.hd td { vertical-align: top; padding: 0; }
.hd .r { width: 34%; text-align: center; font-weight: 700; font-size: 11.5pt; line-height: 1.55; }
.hd .c { width: 32%; text-align: center; }
.hd .l { width: 34%; text-align: right; font-weight: 700; font-size: 11.5pt; line-height: 1.9; padding-top: 4mm; }
.hd .l div { white-space: nowrap; }
.bism { font-size: 11pt; font-weight: 700; line-height: 1.4; }
.emblem { display: block; margin: 2mm auto 0; width: 30mm; height: auto; }
.rule { border: 0; border-top: 1.2pt solid #111; margin: 4mm 0 0; }
.rcpt { margin-top: 9mm; font-weight: 700; font-size: 15pt; line-height: 1.7; }
.rcpt .pre { display: inline-block; }
.rcpt .hon { display: block; font-size: 14pt; }
.greet { margin-top: 6mm; text-align: center; font-weight: 700; font-size: 13.5pt; }
.subj { margin-top: 7mm; font-weight: 700; font-size: 14.5pt; text-decoration: underline; text-underline-offset: 3pt; }
.ref { margin-top: 2mm; font-size: 12pt; }
.body { margin-top: 6mm; white-space: pre-wrap; text-align: justify; font-size: 14pt; line-height: 2; orphans: 3; widows: 3; }
/* آخر فقرة من النص (.tail) + الخاتمة + التوقيع (.fin) تبقى معاً: لا تنزل الخاتمة أو التوقيع وحدهما إلى صفحة جديدة. */
.end .body { margin-top: 0 !important; }
.tail { break-after: avoid; page-break-after: avoid; }
.tail.keep { break-inside: avoid; page-break-inside: avoid; }
.fin { break-inside: avoid; page-break-inside: avoid; }
.close { margin-top: 8mm; text-align: center; font-weight: 700; font-size: 14pt; break-after: avoid; page-break-after: avoid; }
.sign { margin-top: 10mm; margin-right: auto; margin-left: 0; width: 62mm; text-align: center; page-break-inside: avoid; break-inside: avoid; }
.sign .t { font-weight: 700; font-size: 13.5pt; }
.sign .n { font-weight: 700; font-size: 14pt; }
.sign .space { height: 34mm; }
/* التذييل ثابت أسفل الإطار في كل صفحة (خارج التدفق) فلا يدفع محتوى المذكرة لصفحة جديدة. */
.foot { position: fixed; left: 8mm; right: 8mm; bottom: 10.5mm; text-align: center; font-size: 8.5pt; line-height: 1.4; color: #666; }
/* مستوى ضغط 1: تقليص المسافات فقط لتتسع المذكرة في صفحة واحدة. */
body.c1 .rcpt { margin-top: 6mm; }
body.c1 .greet { margin-top: 4mm; }
body.c1 .subj { margin-top: 5mm; }
body.c1 .body { margin-top: 4mm; font-size: 13.5pt; line-height: 1.8; }
body.c1 .close { margin-top: 5mm; }
body.c1 .sign { margin-top: 4mm; }
body.c1 .sign .space { height: 20mm; }
/* مستوى ضغط 2: خط أصغر قليلاً (يبقى مقروءاً) عندما لا يكفي المستوى 1. */
body.c2 .emblem { width: 24mm; }
body.c2 .rcpt { margin-top: 4mm; font-size: 14pt; line-height: 1.5; }
body.c2 .rcpt .hon { font-size: 13pt; }
body.c2 .greet { margin-top: 3mm; font-size: 12.5pt; }
body.c2 .subj { margin-top: 3mm; font-size: 13.5pt; }
body.c2 .body { margin-top: 3mm; font-size: 12.5pt; line-height: 1.65; }
body.c2 .close { margin-top: 3mm; font-size: 13pt; }
body.c2 .sign { margin-top: 3mm; }
body.c2 .sign .space { height: 15mm; }
`;

const arDate = (ts: number) => {
  const d = new Date(ts);
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
};

// تقدير ارتفاع المذكرة بوحدة «سطر نص عادي» لاختيار مستوى الضغط قبل الطباعة (دالة صرفة، لا تعتمد على المتصفح).
// الهدف: المذكرة التي تتجاوز الصفحة بقليل تُضغط مسافاتها لتبقى في صفحة واحدة بدل أن ينزل التوقيع وحده.
const CHARS_PER_LINE = 80; // تقدير متحفّظ لعدد الأحرف في سطر النص بعرض 176mm وخط 14pt (مُقاس من مذكرة فعلية ≈ 90)
export const MEMO_LINE_CAPACITY = { c0: 7, c1: 12, c2: 17 } as const; // أقصى أسطر نص تتسع في صفحة واحدة لكل مستوى (مُعايَرة بطباعة فعلية، مع هامش سطر)

export function estimateMemoLines(m: MemoPrintInput): number {
  const paras = String(m.body || '').split('\n');
  let lines = 0;
  for (const p of paras) lines += Math.max(1, Math.ceil(p.length / CHARS_PER_LINE));
  lines += Math.max(0, Math.ceil((m.subject.length + 9) / 55) - 1);
  lines += Math.max(0, Math.ceil((m.recipient.length + 9) / 45) - 1);
  return lines;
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

export function renderMemoHtml(m: MemoPrintInput, opts?: { fitLevel?: MemoFitLevel }): string {
  const lvl = opts?.fitLevel ?? memoFitLevel(m);
  const { main: bodyMain, gaps, tail: bodyTail } = splitMemoBody(m.body);
  const bodyGaps = '<div class="body">&#8203;</div>'.repeat(gaps);
  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>' + h('مذكرة ' + m.memoNumber) + '</title><style>' + CSS + '</style></head><body' + (lvl ? ' class="c' + lvl + '"' : '') + '>' +
    '<div class="frame"></div>' +
    '<div class="foot">' + h(Identity.appName + ' ' + Identity.appVersion) + ' — وثيقة رسمية سرية — ' + h(m.memoNumber) + '</div>' +
    '<table class="wrap"><thead><tr><td></td></tr></thead><tfoot><tr><td></td></tr></tfoot><tbody><tr><td>' +
    // الترويسة: العمود الأول في RTL هو الأيمن.
    '<table class="hd"><tr>' +
    '<td class="r"><div>' + h(Identity.republic) + '</div><div>' + h(Identity.ministry) + '</div><div>' +
    h(Identity.criminalDept) + '</div><div>' + h(Identity.governorateFull) + '</div></td>' +
    '<td class="c"><div class="bism">' + h(Identity.bismillah) + '</div>' +
    '<img class="emblem" alt="" src="' + EMBLEM_SVG_DATA_URI + '"/></td>' +
    '<td class="l"><div>رقم : <bdi>' + h(m.memoNumber) + '</bdi></div>' +
    '<div>التاريخ : <bdi>' + h(arDate(m.memoDate)) + 'م</bdi></div></td>' +
    '</tr></table>' +
    '<hr class="rule"/>' +
    '<div class="rcpt"><span class="pre">الأخوة / ' + h(m.recipient) + '</span><span class="hon">المحترم</span></div>' +
    '<div class="greet">تحية طيبة ... وبعد :-</div>' +
    '<div class="subj">الموضوع : ' + h(m.subject) + '</div>' +
    (m.caseNumber ? '<div class="ref">مرتبطة بالقضية رقم : <bdi>' + h(m.caseNumber) + '</bdi></div>' : '') +
    '<div class="body">' + h(bodyMain) + '</div>' + bodyGaps +
    '<div class="end"><div class="body tail' + (bodyTail.length <= 320 ? ' keep' : '') + '">' + h(bodyTail) + '</div>' +
    '<div class="fin"><div class="close">وتقبلوا خالص تحياتنا ،،،</div>' +
    '<div class="sign"><div class="t">' + h(Identity.memoDirectorTitle) + '</div>' +
    '<div class="n">' + h(Identity.memoDirectorName) + '</div><div class="space"></div></div></div></div>' +
    '</td></tr></tbody></table></body></html>';
}

// اسم ملف آمن: أحرف عربية/لاتينية/أرقام فقط.
export function memoPdfFileName(memoNumber: string): string {
  const base = String(memoNumber).replace(/[^؀-ۿa-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'memo';
  return 'memo_' + base + '.pdf';
}
