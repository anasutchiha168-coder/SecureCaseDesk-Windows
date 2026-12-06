// SECURECASEDESK_DETAINEES_V22_S9 + SECURECASEDESK_EXCEL_FLEX_V1
// فكّ ضغط ملف xlsx (أرشيف zip) ثم تمريره للقارئ النقي، مع أسباب فشل واضحة بدل رسالة عامة:
//   XLSX_LEGACY_OR_ENCRYPTED : ملف xls قديم أو ملف محمي بكلمة مرور (حاوية OLE وليست zip)
//   XLSX_INVALID             : ملف تالف أو ليس xlsx
//   XLSX_NO_SHEET            : لا توجد ورقة بيانات قابلة للقراءة
import { unzipSync, strFromU8 } from 'fflate';
import type { RawRow } from './excel-import';
import { parseXlsxWorkbook, type SheetInfo } from './xlsx-reader';

const WANTED = /^(xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/styles\.xml|xl\/worksheets\/[^/]+\.xml)$/;

export function readXlsxWorkbook(bytes: Uint8Array): { rows: RawRow[]; info: SheetInfo } {
  if (bytes.length >= 4 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0) {
    throw new Error('XLSX_LEGACY_OR_ENCRYPTED');
  }
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => WANTED.test(f.name) });
  } catch {
    throw new Error('XLSX_INVALID');
  }
  const cache = new Map<string, string | null>();
  const read = (p: string): string | null => {
    if (cache.has(p)) return cache.get(p) ?? null;
    const u = files[p];
    const s = u ? strFromU8(u) : null;
    cache.set(p, s);
    return s;
  };
  return parseXlsxWorkbook(read);
}

export function readXlsxBytes(bytes: Uint8Array): RawRow[] {
  return readXlsxWorkbook(bytes).rows;
}
