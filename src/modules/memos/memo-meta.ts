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
