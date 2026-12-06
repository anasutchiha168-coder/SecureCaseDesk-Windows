// SECURECASEDESK_EXCEL_FLEX_V1 - قراءة مرنة للتواريخ والأرقام القادمة من Excel (دالة نقية، بلا قاعدة بيانات).
// لا تخمين: ما لا يمكن قراءته بيقين تُعيده null ليُحفظ نصه الأصلي مع تنبيه.

export interface ParsedDate { iso: string; ambiguous: boolean }

/** يحوّل الأرقام العربية-الهندية والفارسية إلى 0-9. */
export function asciiDigits(s: string): string {
  return s
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));
}

const MONTHS: Record<string, number> = {
  يناير: 1, فبراير: 2, مارس: 3, ابريل: 4, أبريل: 4, مايو: 5, يونيو: 6, يوليو: 7, اغسطس: 8, أغسطس: 8,
  سبتمبر: 9, اكتوبر: 10, أكتوبر: 10, نوفمبر: 11, ديسمبر: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function valid(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function serialToIso(n: number): string | null {
  if (!Number.isFinite(n) || n < 1) return null;
  const d = new Date(Math.round((n - 25569) * 86_400_000));
  if (Number.isNaN(d.getTime())) return null;
  return valid(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

const fullYear = (yy: string): number => (yy.length === 4 ? Number(yy) : Number(yy) <= 69 ? 2000 + Number(yy) : 1900 + Number(yy));

export function parseFlexibleDate(raw: string | null | undefined): ParsedDate | null {
  if (raw === null || raw === undefined) return null;
  let s = asciiDigits(String(raw)).trim();
  if (!s) return null;
  if (/هـ|هجري/.test(s)) return null;                       // تاريخ هجري: لا نحوّله بالتخمين
  s = s.replace(/\s*(م|ميلادي)\s*$/, '').trim();            // علامة التاريخ الميلادي
  s = s.replace(/[T\s]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(Z|[AP]M|ص|م)?\s*$/i, '').trim(); // حذف الوقت

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) { const iso = valid(Number(m[1]), Number(m[2]), Number(m[3])); return iso ? { iso, ambiguous: false } : null; }

  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) { const iso = valid(Number(m[1]), Number(m[2]), Number(m[3])); return iso ? { iso, ambiguous: false } : null; }

  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s);
  if (m) {
    const a = Number(m[1]); const b = Number(m[2]); const y = fullYear(m[3]);
    let day = a; let mon = b; let ambiguous = false;
    if (a > 12 && b <= 12) { day = a; mon = b; }
    else if (b > 12 && a <= 12) { day = b; mon = a; }
    else if (a <= 12 && b <= 12) { day = a; mon = b; ambiguous = a !== b; } // الافتراض: يوم/شهر/سنة مع تنبيه
    const iso = valid(y, mon, day);
    return iso ? { iso, ambiguous } : null;
  }

  m = /^(\d{1,2})[\s-]+([A-Za-z\u0600-\u06FF]+)[\s,-]+(\d{4})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()] ?? MONTHS[m[2]];
    if (mon) { const iso = valid(Number(m[3]), mon, Number(m[1])); return iso ? { iso, ambiguous: false } : null; }
    return null;
  }

  if (/^\d{5}(\.\d+)?$/.test(s)) {                           // رقم تسلسلي لتاريخ Excel خرج كنص
    const n = Number(s);
    if (n >= 20000 && n <= 80000) { const iso = serialToIso(n); return iso ? { iso, ambiguous: false } : null; }
  }
  return null;
}

/** عمر صحيح من نص مثل «30» أو «٣٠» أو «30 سنة»؛ غير ذلك null. */
export function parseAge(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = /^(\d{1,3})(?:\s*(?:سنه|سنة|عام|years?|y))?$/i.exec(asciiDigits(String(raw)).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 0 && n <= 130 ? n : null;
}
