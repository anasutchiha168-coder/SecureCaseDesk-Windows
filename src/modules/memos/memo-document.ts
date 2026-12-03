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
