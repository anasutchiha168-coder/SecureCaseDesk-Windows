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
.body { margin-top: 6mm; white-space: pre-wrap; text-align: justify; font-size: 14pt; line-height: 2; }
.close { margin-top: 8mm; text-align: center; font-weight: 700; font-size: 14pt; page-break-inside: avoid; }
.sign { margin-top: 10mm; margin-right: auto; margin-left: 0; width: 62mm; text-align: center; page-break-inside: avoid; break-inside: avoid; }
.sign .t { font-weight: 700; font-size: 13.5pt; }
.sign .n { font-weight: 700; font-size: 14pt; }
.sign .space { height: 34mm; }
.foot { margin-top: 8mm; text-align: center; font-size: 8.5pt; color: #666; }
`;

const arDate = (ts: number) => {
  const d = new Date(ts);
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
};

export function renderMemoHtml(m: MemoPrintInput): string {
  return '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"/>' +
    '<title>' + h('مذكرة ' + m.memoNumber) + '</title><style>' + CSS + '</style></head><body>' +
    '<div class="frame"></div>' +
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
    '<div class="body">' + h(m.body || '') + '</div>' +
    '<div class="close">وتقبلوا خالص تحياتنا ،،،</div>' +
    '<div class="sign"><div class="t">' + h(Identity.memoDirectorTitle) + '</div>' +
    '<div class="n">' + h(Identity.memoDirectorName) + '</div><div class="space"></div></div>' +
    '<div class="foot">' + h(Identity.appName + ' ' + Identity.appVersion) + ' — وثيقة رسمية سرية — ' + h(m.memoNumber) + '</div>' +
    '</td></tr></tbody></table></body></html>';
}

// اسم ملف آمن: أحرف عربية/لاتينية/أرقام فقط.
export function memoPdfFileName(memoNumber: string): string {
  const base = String(memoNumber).replace(/[^؀-ۿa-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'memo';
  return 'memo_' + base + '.pdf';
}
