#!/usr/bin/env bash
# SecureCaseDesk — القسم الأول: تطوير تبويب القضايا (CASES_V2)
# التشغيل من جذر المشروع (المجلد الذي فيه package.json و src):   bash apply-cases-v2.sh
# آمن: يفحص أولاً، ينسخ احتياطياً الملفات التي سيعدّلها، ولا يغيّر شيئاً إذا لم تنطبق التعديلات.
set -euo pipefail

if [ ! -f package.json ] || [ ! -d src/modules/cases ] || ! grep -q '"name": "securecasedesk"' package.json; then
  echo "❌ شغّل السكربت من جذر مشروع SecureCaseDesk (حيث يوجد package.json والمجلد src)." >&2; exit 1
fi
if [ -f src/modules/cases/cases-query.ts ]; then
  echo "ℹ️ يبدو أن التعديلات مطبّقة مسبقاً (src/modules/cases/cases-query.ts موجود). لا شيء لفعله."; exit 0
fi

PATCH_FILE="$(mktemp 2>/dev/null || echo ./.cases-v2.patch.tmp)"
trap 'rm -f "$PATCH_FILE"' EXIT
cat > "$PATCH_FILE" <<'CASES_V2_PATCH_EOF'
diff --git a/package.json b/package.json
index d851fe2..35a1a67 100644
--- a/package.json
+++ b/package.json
@@ -83,6 +83,7 @@
     "final-report:view": "python3 scripts/final-report.py report",
     "test:sync-readiness": "tsx --tsconfig tests/tsconfig.json --test tests/sync-readiness.test.ts",
     "test:cases-actions": "tsx --tsconfig tests/tsconfig.json --test tests/cases-actions.test.ts",
+    "test:cases-migration": "tsx --tsconfig tests/tsconfig.json --test tests/cases-migration-live.test.ts",
     "test:excel-import": "tsx --tsconfig tests/tsconfig.json --test tests/excel-import.test.ts",
     "test:detainees-integrity": "tsx --tsconfig tests/tsconfig.json --test tests/detainees-integrity.test.ts",
     "test:xlsx-reader": "tsx --tsconfig tests/tsconfig.json --test tests/xlsx-reader.test.ts tests/xlsx-zip.test.ts"
diff --git a/src/app/(tabs)/cases.tsx b/src/app/(tabs)/cases.tsx
index 822c442..2a13e03 100644
--- a/src/app/(tabs)/cases.tsx
+++ b/src/app/(tabs)/cases.tsx
@@ -5,6 +5,7 @@ import { View, Text, FlatList, Alert, Pressable } from 'react-native';
 import {
   FolderOpen, FolderPlus, FolderCheck, AlertTriangle, Layers, Building2, Tag, CalendarDays, RefreshCw,
   UserRound, MapPin, ArrowUpDown, History, Paperclip, Check, Pencil, ArrowRightLeft, Archive, ArchiveRestore, UserCog,
+  Users, Inbox, ArrowUpRight, FileText,
 } from 'lucide-react-native';
 import { Colors, Palette, Type } from '@/constants/theme';
 import { ROW } from '@/constants/rtl';
@@ -12,9 +13,10 @@ import { AttachmentsButton } from '@/components/attachments/AttachmentsSheet';
 import { useAuth } from '@/context/AuthContext';
 import { can } from '@/security/permissions';
 import { ForbiddenError, type Session } from '@/security/guard';
-import { listCases, listDepartmentOptions, insertCase, DuplicateCaseError, type CaseItem } from '@/services/cases.service';
+import { listCases, getCase, getCaseCounts, getUserNames, listDepartmentOptions, insertCase, DuplicateCaseError, type CaseItem } from '@/services/cases.service';
+import { EditCaseSheet, StatusSheet, SettlementSheet, ReferSheet, statusColor } from '@/components/cases/CaseActionSheets';
 import { getCaseHistory, type CaseHistoryItem } from '@/services/cases-actions.service';
-import { CASE_STATUSES, ARCHIVED_STATUS, CLOSED_STATUSES } from '@/modules/cases/cases-actions';
+import { ARCHIVED_STATUS, CLOSED_STATUSES, SETTLED_STATUS, isoDate } from '@/modules/cases/cases-actions';
 import {
   Screen, PageHeader, IconBtn, Card, Pill, MetaItem, StatStrip, SearchField, FilterChips, Btn, Field, SelectField,
   Sheet, ListSkeleton, SectionTitle, type MiniStat, type ChipOpt,
@@ -25,19 +27,11 @@ import { FadeIn } from '@/components/ui/Motion';
 
 interface DepartmentItem { id: string; name: string }
 type SortMode = 'newest' | 'oldest' | 'number';
-type DetailTab = 'overview' | 'people' | 'history' | 'files';
 
 const SORT_LABEL: Record<SortMode, string> = { newest: 'الأحدث تحديثاً', oldest: 'الأقدم', number: 'رقم القضية' };
 const NEXT_SORT: Record<SortMode, SortMode> = { newest: 'oldest', oldest: 'number', number: 'newest' };
 
-function statusColor(status: string): string {
-  if (status === 'قيد التحقيق') return Palette.red;
-  if (status === 'محالة') return Palette.purple;
-  if (status === 'مغلقة') return Palette.green;
-  if (status === ARCHIVED_STATUS) return Colors.textMuted;
-  return Palette.blue; // جديدة
-}
-
+const fmtDay = (ms: number | null | undefined) => { const d = isoDate(ms); return d ? d.split('-').join('/') : '—'; }; // تواريخ الصلح والصادر والوارد (يوم فقط، بلا انزياح منطقة زمنية)
 const fmtDate = (ts: number | null | undefined) =>
   ts ? new Date(ts).toLocaleDateString('ar-YE', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
 const fmtDateTime = (ts: number) =>
@@ -47,7 +41,10 @@ const fmtDateTime = (ts: number) =>
 const FIELD_LABEL: Record<string, string> = {
   title: 'العنوان', complainant: 'المُبلغ / المجني عليه', suspects: 'المشتبه بهم', case_type: 'نوع القضية',
   incident_location: 'موقع الحادث', incident_details: 'تفاصيل الواقعة', status: 'الحالة',
-  officer_id: 'المسؤول عن القضية', department_id: 'القسم',
+  officer_id: 'المسؤول عن القضية', department_id: 'القسم', case_number: 'رقم القضية',
+  settlement_date: 'تاريخ الصلح', settlement_parties: 'أطراف الصلح', settlement_notes: 'ملاحظات الصلح',
+  outgoing_entity: 'جهة الصادر', outgoing_number: 'رقم الصادر', outgoing_date: 'تاريخ الصادر', outgoing_subject: 'موضوع الصادر',
+  incoming_entity: 'جهة الوارد', incoming_number: 'رقم الوارد', incoming_date: 'تاريخ الوارد', incoming_subject: 'موضوع الوارد',
 };
 const ACTION_LOOK: Record<string, { label: string; icon: React.ElementType; color: string }> = {
   update: { label: 'تعديل بيانات', icon: Pencil, color: Palette.gold },
@@ -56,6 +53,7 @@ const ACTION_LOOK: Record<string, { label: string; icon: React.ElementType; colo
   unarchive: { label: 'إلغاء الأرشفة', icon: ArchiveRestore, color: Palette.green },
   assign: { label: 'إسناد', icon: UserCog, color: Palette.purple },
   transfer: { label: 'نقل بين الأقسام', icon: ArrowRightLeft, color: Palette.blue },
+  refer: { label: 'إحالة إلى ضابط آخر', icon: UserCog, color: Palette.cyan },
 };
 
 /* ───────────── بطاقة القضية ───────────── */
@@ -87,13 +85,22 @@ const CaseCard = React.memo(function CaseCard({ item, dept, index, onOpen }: { i
 });
 
 /* ───────────── تفاصيل القضية ───────────── */
-function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null; dept: string; session: Session | null; onClose: () => void }) {
+type DetailTab = 'overview' | 'people' | 'docs' | 'history' | 'files';
+type CaseAction = 'edit' | 'status' | 'settlement' | 'refer';
+const Row = ({ children }: { children: React.ReactNode }) => <View style={{ flexDirection: ROW, flexWrap: 'wrap', rowGap: 12, columnGap: 12 }}>{children}</View>;
+
+function CaseDetails({ item, dept, officerName, session, canEdit, canStatus, canRefer, historyVersion, onAction, onClose }: {
+  item: CaseItem | null; dept: string; officerName: string; session: Session | null;
+  canEdit: boolean; canStatus: boolean; canRefer: boolean; historyVersion: number;
+  onAction: (a: CaseAction) => void; onClose: () => void;
+}) {
   const [tab, setTab] = useState<DetailTab>('overview');
   const [history, setHistory] = useState<CaseHistoryItem[] | null>(null);
   const [hErr, setHErr] = useState(false);
   const id = item?.id;
 
   useEffect(() => { setTab('overview'); setHistory(null); setHErr(false); }, [id]);
+  useEffect(() => { setHistory(null); setHErr(false); }, [historyVersion]); // بعد أي إجراء: يُعاد تحميل السجل
   const loadHistory = useCallback(async () => {
     if (!id) return;
     setHErr(false);
@@ -103,10 +110,11 @@ function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null;
   useEffect(() => { if (tab === 'history' && history === null && !hErr) void loadHistory(); }, [tab, history, hErr, loadHistory]);
 
   const tabs: ChipOpt<DetailTab>[] = [
-    { key: 'overview', label: 'نظرة عامة' }, { key: 'people', label: 'الأشخاص' },
+    { key: 'overview', label: 'نظرة عامة' }, { key: 'people', label: 'الأشخاص' }, { key: 'docs', label: 'الصادر والوارد' },
     { key: 'history', label: 'سجل التعديلات', count: history?.length }, { key: 'files', label: 'المرفقات' },
   ];
   const color = item ? statusColor(item.status) : Palette.blue;
+  const archived = item?.status === ARCHIVED_STATUS;
 
   const timeline: TimelineItem[] = (history ?? []).slice().reverse().map((h) => {
     const look = ACTION_LOOK[h.action] ?? { label: h.action, icon: History, color: Palette.cyan };
@@ -114,10 +122,26 @@ function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null;
       key: h.id, icon: look.icon, color: look.color, title: look.label,
       subtitle: (h.executed_by_name ?? '—') + (h.reason ? ' • السبب: ' + h.reason : ''),
       time: fmtDateTime(h.created_at),
-      extra: <CompareRow label={FIELD_LABEL[h.field_name] ?? h.field_name} from={h.previous_value} to={h.new_value} />,
+      extra: <CompareRow label={FIELD_LABEL[h.field_name] ?? h.field_name} from={h.previous_label ?? h.previous_value} to={h.new_label ?? h.new_value} />,
     };
   });
 
+  const docBlock = (title: string, icon: React.ElementType, col: string, e: string | null, n: string | null, d: number | null, subj: string | null) => (
+    <Card accent={col}>
+      <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8, marginBottom: 10 }}>
+        {React.createElement(icon, { color: col, size: 18 })}
+        <Text style={[Type.h3, { color: Colors.textPrimary }]}>{title}</Text>
+      </View>
+      <Row>
+        <MetaItem icon={Building2} label={'جهة ' + title} value={e || '—'} color={col} />
+        <MetaItem icon={Layers} label={'رقم ' + title} value={n || '—'} color={col} />
+        <MetaItem icon={CalendarDays} label={'تاريخ ' + title} value={fmtDay(d)} color={col} />
+      </Row>
+      <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>الموضوع / الملاحظات</Text>
+      <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{subj || '—'}</Text>
+    </Card>
+  );
+
   return (
     <Sheet visible={!!item} onClose={onClose} title={item ? 'قضية ' + item.case_number : ''} subtitle={item?.title}>
       {item ? (
@@ -126,21 +150,49 @@ function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null;
             <Pill label={item.status} color={color} />
             <Text style={[Type.caption, { color: Colors.textMuted }]}>آخر تحديث: {fmtDate(item.updated_at)}</Text>
           </View>
+          {!archived && (canEdit || canStatus || canRefer) ? (
+            <View style={{ flexDirection: ROW, flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
+              {canEdit ? <Btn label="تعديل" icon={Pencil} variant="ghost" onPress={() => onAction('edit')} /> : null}
+              {canStatus ? <Btn label="تغيير الحالة" icon={ArrowRightLeft} variant="ghost" onPress={() => onAction('status')} /> : null}
+              {canRefer ? <Btn label="إحالة القضية إلى ضابط آخر" icon={UserCog} variant="ghost" onPress={() => onAction('refer')} /> : null}
+            </View>
+          ) : null}
           <View style={{ marginHorizontal: -18, marginBottom: 14 }}><FilterChips options={tabs} value={tab} onChange={setTab} /></View>
 
           {tab === 'overview' ? (
-            <Card>
-              <View style={{ flexDirection: ROW, flexWrap: 'wrap', rowGap: 12, columnGap: 12 }}>
-                <MetaItem icon={Layers} label="رقم القضية" value={item.case_number} />
-                <MetaItem icon={Tag} label="نوع القضية" value={item.case_type} />
-                <MetaItem icon={Building2} label="القسم" value={dept} />
-                <MetaItem icon={CalendarDays} label="تاريخ التسجيل" value={fmtDate(item.registration_date)} />
-                <MetaItem icon={MapPin} label="موقع الحادث" value={item.incident_location || '—'} />
-                <MetaItem icon={RefreshCw} label="آخر تحديث" value={fmtDate(item.updated_at)} />
-              </View>
-              <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 14 }]}>ملخص الواقعة</Text>
-              <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{item.incident_details || 'لا توجد تفاصيل مسجلة.'}</Text>
-            </Card>
+            <View style={{ gap: 12 }}>
+              <Card>
+                <Row>
+                  <MetaItem icon={Layers} label="رقم القضية" value={item.case_number} />
+                  <MetaItem icon={Tag} label="نوع القضية" value={item.case_type} />
+                  <MetaItem icon={Building2} label="القسم" value={dept} />
+                  <MetaItem icon={UserCog} label="الضابط المسؤول" value={officerName} />
+                  <MetaItem icon={CalendarDays} label="تاريخ التسجيل" value={fmtDate(item.registration_date)} />
+                  <MetaItem icon={MapPin} label="موقع الحادث" value={item.incident_location || '—'} />
+                  <MetaItem icon={RefreshCw} label="آخر تحديث" value={fmtDate(item.updated_at)} />
+                </Row>
+                <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 14 }]}>ملخص الواقعة</Text>
+                <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{item.incident_details || 'لا توجد تفاصيل مسجلة.'}</Text>
+              </Card>
+              {item.status === SETTLED_STATUS || item.settlement_date ? (
+                <Card accent={Palette.gold}>
+                  <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
+                    <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
+                      <Users color={Palette.gold} size={18} />
+                      <Text style={[Type.h3, { color: Colors.textPrimary }]}>بيانات الصلح</Text>
+                    </View>
+                    {canEdit && item.status === SETTLED_STATUS && !archived ? <Btn label="تعديل الصلح" icon={Pencil} variant="ghost" onPress={() => onAction('settlement')} /> : null}
+                  </View>
+                  <Row>
+                    <MetaItem icon={CalendarDays} label="تاريخ الصلح" value={fmtDay(item.settlement_date)} color={Palette.gold} />
+                    <MetaItem icon={Users} label="أطراف الصلح" value={item.settlement_parties || 'غير مسجلة'} color={Palette.gold} />
+                  </Row>
+                  <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>ملاحظات / تفاصيل الصلح</Text>
+                  <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{item.settlement_notes || '—'}</Text>
+                  {item.status !== SETTLED_STATUS ? <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 8 }]}>محفوظة من صلح سابق؛ حالة القضية الحالية: {item.status}.</Text> : null}
+                </Card>
+              ) : null}
+            </View>
           ) : null}
 
           {tab === 'people' ? (
@@ -151,6 +203,17 @@ function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null;
               <Card accent={Palette.red}>
                 <MetaItem icon={UserRound} label="المشتبه بهم" value={item.suspects || 'غير مسجل'} color={Palette.red} />
               </Card>
+              <Card accent={Palette.cyan}>
+                <MetaItem icon={UserCog} label="الضابط المسؤول عن القضية" value={officerName} color={Palette.cyan} />
+              </Card>
+            </View>
+          ) : null}
+
+          {tab === 'docs' ? (
+            <View style={{ gap: 12 }}>
+              {docBlock('الصادر', ArrowUpRight, Palette.blue, item.outgoing_entity, item.outgoing_number, item.outgoing_date, item.outgoing_subject)}
+              {docBlock('الوارد', Inbox, Palette.green, item.incoming_entity, item.incoming_number, item.incoming_date, item.incoming_subject)}
+              {canEdit && !archived ? <Btn label="تسجيل / تعديل الصادر والوارد" icon={FileText} variant="ghost" onPress={() => onAction('edit')} /> : null}
             </View>
           ) : null}
 
@@ -181,10 +244,19 @@ function CaseDetails({ item, dept, session, onClose }: { item: CaseItem | null;
 export default function CasesScreen() {
   const { user } = useAuth();
   const session = useMemo<Session | null>(() => (user ? { userId: user.id, role: user.role } : null), [user?.id, user?.role]);
-  const canManage = can(user?.role, 'cases.manage');
+  const canManage = can(user?.role, 'cases.add'); // زر إضافة قضية
+  const canEdit = can(user?.role, 'cases.edit');
+  const canStatus = can(user?.role, 'cases.status');
+  const canRefer = can(user?.role, 'cases.refer');
+  const isAdmin = user?.role === 'admin';
   const deniedAlerted = useRef(false);
   const [cases, setCases] = useState<CaseItem[]>([]);
-  const [allCases, setAllCases] = useState<CaseItem[]>([]); // بلا بحث: أساس الإحصائيات
+  const [totals, setTotals] = useState<Record<string, number>>({}); // عدّادات القاعدة كلها (بلا بحث/تصنيف): أساس لوحة الإحصائيات
+  const [counts, setCounts] = useState<Record<string, number>>({}); // عدّادات نتيجة البحث الحالي: أساس أرقام أزرار التصنيف
+  const [officerNames, setOfficerNames] = useState<Record<string, string>>({});
+  const [action, setAction] = useState<CaseAction | null>(null);
+  const [historyVersion, setHistoryVersion] = useState(0);
+  const [toast, setToast] = useState('');
   const [departments, setDepartments] = useState<DepartmentItem[]>([]);
   const [loading, setLoading] = useState(true);
   const [failed, setFailed] = useState(false);
@@ -223,12 +295,17 @@ export default function CasesScreen() {
     }
   }, [session]);
 
-  const loadCases = useCallback(async (query: string = '') => {
+  // التصنيف والبحث والعدّادات كلها من قاعدة البيانات (ضمن نطاق صلاحية المستخدم)، لا تصفية شكلية في الواجهة.
+  const loadCases = useCallback(async (query: string = '', status: string = 'all') => {
     if (!session) return;
     try {
-      const rows = await listCases(session, query);
-      setCases(rows);
-      if (query === '') setAllCases(rows);
+      const [rows, c, t] = await Promise.all([
+        listCases(session, query, false, status),
+        getCaseCounts(session, query),
+        query === '' ? getCaseCounts(session, '') : Promise.resolve(null),
+      ]);
+      setCases(rows); setCounts(c);
+      if (t) setTotals(t); else if (Object.keys(totals).length === 0) setTotals(await getCaseCounts(session, ''));
       setFailed(false);
     } catch (error) {
       setCases([]);
@@ -239,15 +316,37 @@ export default function CasesScreen() {
         setFailed(true);
       }
     } finally { setLoading(false); }
+    // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [session]);
 
-  useEffect(() => { loadDepartments(); loadCases(); }, [loadDepartments, loadCases]);
+  useEffect(() => { loadDepartments(); }, [loadDepartments]);
 
+  // يُعاد التحميل من القاعدة عند تغيّر البحث أو التصنيف (البحث بمهلة قصيرة).
   useEffect(() => {
     if (debounceRef.current) clearTimeout(debounceRef.current);
-    debounceRef.current = setTimeout(() => { loadCases(searchQuery); }, 300);
+    debounceRef.current = setTimeout(() => { loadCases(searchQuery, statusFilter); }, searchQuery ? 300 : 0);
     return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
-  }, [searchQuery, loadCases]);
+  }, [searchQuery, statusFilter, loadCases]);
+
+  // اسم الضابط المسؤول للقضية المفتوحة.
+  useEffect(() => {
+    const oid = detail?.officer_id;
+    if (!session || !oid || officerNames[oid]) return;
+    getUserNames(session, [oid]).then((m) => setOfficerNames((p) => ({ ...p, ...m }))).catch(() => undefined);
+    // eslint-disable-next-line react-hooks/exhaustive-deps
+  }, [detail?.officer_id, session]);
+
+  // بعد أي إجراء ناجح/فاشل: تُجلب القضية والقوائم والعدّادات من القاعدة، فتنتقل القضية للتصنيف المناسب وتتحدث الواجهة فوراً.
+  const afterAction = useCallback(async (caseId: string, message: string) => {
+    if (!session) return;
+    try {
+      const fresh = await getCase(session, caseId);
+      setDetail(fresh); // null إن خرجت القضية عن النطاق
+      await loadCases(searchQuery, statusFilter);
+      setHistoryVersion((v) => v + 1);
+      if (message) { setToast(message); setTimeout(() => setToast(''), 3500); }
+    } catch (e) { console.error('[cases] refresh error:', e); }
+  }, [session, loadCases, searchQuery, statusFilter]);
 
   const resetForm = () => {
     setCaseNumber(''); setTitle(''); setCaseType(''); setComplainant('');
@@ -267,8 +366,8 @@ export default function CasesScreen() {
         caseNumber: trimmedNumber, title: trimmedTitle, caseType: trimmedType,
         complainant, suspects, incidentLocation, incidentDetails, departmentId: selectedDept?.id ?? null,
       });
-      setModalVisible(false); resetForm(); await loadCases(searchQuery);
-      if (searchQuery !== '') await loadCases('');
+      setModalVisible(false); resetForm(); await loadCases(searchQuery, statusFilter);
+      if (searchQuery !== '' || statusFilter !== 'all') setTotals(await getCaseCounts(session, ''));
     } catch (error) {
       if (error instanceof ForbiddenError) Alert.alert('تنبيه', 'ليست لديك صلاحية');
       else if (error instanceof DuplicateCaseError) Alert.alert('خطأ', `رقم القضية "${trimmedNumber}" مستخدم مسبقاً`);
@@ -277,32 +376,34 @@ export default function CasesScreen() {
   };
 
   const stats = useMemo(() => {
-    const total = allCases.length;
-    const closed = allCases.filter((c) => c.status === 'مغلقة').length;
-    const open = allCases.filter((c) => !CLOSED_STATUSES.includes(c.status)).length;
-    const inv = allCases.filter((c) => c.status === 'قيد التحقيق').length;
-    return { total, closed, open, inv };
-  }, [allCases]);
+    const n = (st: string) => totals[st] ?? 0;
+    const total = Object.values(totals).reduce((x, y) => x + y, 0);
+    const finished = CLOSED_STATUSES.filter((st) => st !== ARCHIVED_STATUS).reduce((x, st) => x + n(st), 0); // المنتهية = مغلقة + متصالح عليها
+    return { total, closed: n('مغلقة'), settled: n(SETTLED_STATUS), open: total - finished, inv: n('قيد التحقيق') };
+  }, [totals]);
 
   const tiles: MiniStat[] = [
     { key: 't', label: 'إجمالي القضايا', value: stats.total, color: Palette.blue, icon: Layers },
     { key: 'o', label: 'القضايا المفتوحة', value: stats.open, color: Palette.cyan, icon: FolderOpen },
-    { key: 'c', label: 'القضايا المغلقة', value: stats.closed, color: Palette.green, icon: FolderCheck },
     { key: 'i', label: 'قيد التحقيق', value: stats.inv, color: Palette.red, icon: AlertTriangle },
+    { key: 'c', label: 'القضايا المغلقة', value: stats.closed, color: Palette.green, icon: FolderCheck },
+    { key: 's', label: 'متصالح عليها', value: stats.settled, color: Palette.gold, icon: Users },
   ];
 
+  // أزرار التصنيف: الكل / قيد التحقيق / المغلقة / المتصالح عليها / جديدة / محالة. أرقامها من القاعدة.
+  const CHIP_ORDER = ['قيد التحقيق', 'مغلقة', SETTLED_STATUS, 'جديدة', 'محالة'];
   const chips: ChipOpt<string>[] = useMemo(() => ([
-    { key: 'all', label: 'الكل', count: cases.length },
-    ...CASE_STATUSES.map((st) => ({ key: st as string, label: st as string, count: cases.filter((c) => c.status === st).length, color: statusColor(st) })),
-  ]), [cases]);
+    { key: 'all', label: 'جميع القضايا', count: Object.values(counts).reduce((x, y) => x + y, 0) },
+    ...CHIP_ORDER.map((st) => ({ key: st, label: st === 'مغلقة' ? 'القضايا المغلقة' : st === SETTLED_STATUS ? 'المتصالح عليها' : st, count: counts[st] ?? 0, color: statusColor(st) })),
+  ]), [counts]);
 
   const visible = useMemo(() => {
-    const rows = statusFilter === 'all' ? cases.slice() : cases.filter((c) => c.status === statusFilter);
+    const rows = cases.slice(); // التصنيف طُبّق في القاعدة؛ هنا الترتيب فقط
     if (sort === 'newest') rows.sort((a, b) => b.updated_at - a.updated_at);
     else if (sort === 'oldest') rows.sort((a, b) => a.updated_at - b.updated_at);
     else rows.sort((a, b) => a.case_number.localeCompare(b.case_number, 'ar', { numeric: true }));
     return rows;
-  }, [cases, statusFilter, sort]);
+  }, [cases, sort]);
 
   const openDetail = useCallback((c: CaseItem) => setDetail(c), []);
   const renderItem = useCallback(({ item, index }: { item: CaseItem; index: number }) => (
@@ -315,7 +416,7 @@ export default function CasesScreen() {
   const header = (
     <View>
       <StatStrip items={tiles} />
-      <SectionTitle title="سجل القضايا" hint={visible.length + ' من ' + cases.length + ' قضية'} top={20}
+      <SectionTitle title="سجل القضايا" hint={visible.length + ' قضية' + (statusFilter !== 'all' ? ' ضمن «' + statusFilter + '»' : '')} top={20}
         action={
           <Pressable onPress={() => setSort(NEXT_SORT[sort])} accessibilityRole="button" accessibilityLabel="تغيير الترتيب"
             style={{ flexDirection: ROW, alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 999, backgroundColor: Palette.surface, borderWidth: 1, borderColor: Palette.glassBorder }}>
@@ -336,7 +437,7 @@ export default function CasesScreen() {
       <View style={{ height: 14 }} />
 
       {loading ? <ListSkeleton /> : failed ? (
-        <View style={{ paddingHorizontal: 18 }}><ErrorState message="حدث خطأ أثناء تحميل القضايا." onRetry={() => { setLoading(true); void loadCases(searchQuery); }} /></View>
+        <View style={{ paddingHorizontal: 18 }}><ErrorState message="حدث خطأ أثناء تحميل القضايا." onRetry={() => { setLoading(true); void loadCases(searchQuery, statusFilter); }} /></View>
       ) : (
         <FlatList
           data={visible}
@@ -360,7 +461,21 @@ export default function CasesScreen() {
         />
       )}
 
-      <CaseDetails item={detail} dept={detail ? deptName(detail) : ''} session={session} onClose={() => setDetail(null)} />
+      <CaseDetails item={detail} dept={detail ? deptName(detail) : ''} session={session}
+        officerName={detail?.officer_id ? (officerNames[detail.officer_id] ?? '…') : 'غير مسند'}
+        canEdit={canEdit} canStatus={canStatus} canRefer={canRefer} historyVersion={historyVersion}
+        onAction={setAction} onClose={() => { setDetail(null); setAction(null); }} />
+      <EditCaseSheet item={detail} session={session} visible={action === 'edit'} onClose={() => setAction(null)} onDone={afterAction} departments={departments} isAdmin={isAdmin} />
+      <StatusSheet item={detail} session={session} visible={action === 'status'} onClose={() => setAction(null)} onDone={afterAction} />
+      <SettlementSheet item={detail} session={session} visible={action === 'settlement'} onClose={() => setAction(null)} onDone={afterAction} />
+      <ReferSheet item={detail} session={session} visible={action === 'refer'} onClose={() => setAction(null)} onDone={afterAction} />
+      {toast ? (
+        <View pointerEvents="none" style={{ position: 'absolute', bottom: 24, left: 18, right: 18, alignItems: 'center' }}>
+          <View style={{ backgroundColor: Palette.surfaceHi, borderColor: Palette.green, borderWidth: 1, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 10 }}>
+            <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'center' }]}>{toast}</Text>
+          </View>
+        </View>
+      ) : null}
 
       <Sheet visible={modalVisible} onClose={() => { setModalVisible(false); resetForm(); }} title="تسجيل قضية جديدة" subtitle="الحقول المعلّمة بنجمة إلزامية"
         footer={<>
diff --git a/src/app/(tabs)/users.tsx b/src/app/(tabs)/users.tsx
index 5f5b2b8..27c44a2 100644
--- a/src/app/(tabs)/users.tsx
+++ b/src/app/(tabs)/users.tsx
@@ -51,6 +51,10 @@ const PERM_LABELS: { perm: Permission; label: string }[] = [
   { perm: 'dashboard.view', label: 'لوحة التحكم' },
   { perm: 'cases.view', label: 'عرض القضايا' },
   { perm: 'cases.manage', label: 'إدارة القضايا' },
+  { perm: 'cases.add', label: 'إضافة قضية' },
+  { perm: 'cases.edit', label: 'تعديل القضايا' },
+  { perm: 'cases.status', label: 'تغيير حالة القضية' },
+  { perm: 'cases.refer', label: 'إحالة القضية إلى ضابط آخر' },
   { perm: 'memos.view', label: 'عرض المذكرات' },
   { perm: 'memos.manage', label: 'إدارة المذكرات' },
   { perm: 'detainees.view', label: 'عرض المحتجزين' },
diff --git a/src/components/cases/CaseActionSheets.tsx b/src/components/cases/CaseActionSheets.tsx
new file mode 100644
index 0000000..729fe01
--- /dev/null
+++ b/src/components/cases/CaseActionSheets.tsx
@@ -0,0 +1,319 @@
+// SECURECASEDESK_CASES_V2 — نوافذ إجراءات القضية: تعديل البيانات، تغيير الحالة (مع الصلح)، تعديل الصلح، إحالة القضية إلى ضابط آخر.
+// كل إجراء يمر عبر خدمات حقيقية (صلاحية + نطاق + معاملة + سجل). الواجهة لا تكتب في القاعدة مباشرة.
+import React, { useEffect, useMemo, useState } from 'react';
+import { View, Text, Alert, ScrollView, Pressable } from 'react-native';
+import { Check, UserCog, ArrowRightLeft, Pencil } from 'lucide-react-native';
+import { Colors, Palette, Type, tint } from '@/constants/theme';
+import { ROW } from '@/constants/rtl';
+import { ForbiddenError, type Session } from '@/security/guard';
+import { roleLabel } from '@/security/permissions';
+import type { CaseItem } from '@/services/cases.service';
+import {
+  CaseActionError, CASE_STATUSES, SETTLED_STATUS, isoDate, updateCase, changeCaseStatus, updateCaseSettlement,
+  referCase, listReferralOfficers, listCaseEntities, transferCase, type CasePatch, type ReferralOfficer,
+} from '@/services/cases-actions.service';
+import { Sheet, Btn, Field, SelectField, Card, Pill, SectionTitle } from '@/components/ui/Kit';
+
+export function statusColor(status: string): string {
+  if (status === 'قيد التحقيق') return Palette.red;
+  if (status === 'محالة') return Palette.purple;
+  if (status === 'مغلقة') return Palette.green;
+  if (status === SETTLED_STATUS) return Palette.gold;
+  if (status === 'مؤرشفة') return Colors.textMuted;
+  return Palette.blue; // جديدة
+}
+
+// رسالة عربية واضحة بدل الفشل العام.
+export function explainError(e: unknown): string {
+  if (e instanceof ForbiddenError) return 'ليست لديك صلاحية لتنفيذ هذا الإجراء';
+  if (e instanceof CaseActionError) {
+    switch (e.code) {
+      case 'NO_CHANGES': return 'لا توجد تغييرات للحفظ';
+      case 'NOT_FOUND': return 'القضية غير موجودة أو خارج نطاق صلاحيتك';
+      case 'ARCHIVED': return 'القضية مؤرشفة ولا يمكن تعديلها';
+      case 'REASON_REQUIRED': return 'السبب مطلوب لهذا الإجراء';
+      case 'DUPLICATE_NUMBER': return 'رقم القضية مستخدم مسبقاً';
+      case 'NOT_SETTLED': return 'القضية ليست في حالة «متصالح عليها»';
+      case 'DEPARTMENT_INVALID': return 'القسم غير صالح';
+      default: return e.message && e.message !== e.code ? e.message : 'تعذر تنفيذ الإجراء';
+    }
+  }
+  console.error('[cases] action error:', e);
+  return 'حدث خطأ غير متوقع، لم يتم حفظ أي تغيير';
+}
+
+const todayIso = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
+const norm = (v: string | null | undefined) => (v ?? '').trim();
+
+interface BaseProps { item: CaseItem | null; session: Session | null; visible: boolean; onClose: () => void; onDone: (caseId: string, message: string) => void }
+
+/* ───────────── حقل جهة: اختيار من الجهات المحفوظة أو كتابة جهة جديدة يدوياً ───────────── */
+function EntityField({ label, value, onChange, entities, disabled }: { label: string; value: string; onChange: (v: string) => void; entities: string[]; disabled?: boolean }) {
+  const q = value.trim().toLowerCase();
+  const sugg = useMemo(() => entities.filter((e) => e.toLowerCase() !== q && (!q || e.toLowerCase().includes(q))).slice(0, 12), [entities, q]);
+  return (
+    <View>
+      <Field label={label} value={value} onChangeText={onChange} editable={!disabled} placeholder="اختر من الجهات أو اكتب اسم جهة جديدة" />
+      {sugg.length > 0 ? (
+        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginTop: -8, marginBottom: 12 }} contentContainerStyle={{ gap: 8 }}>
+          {sugg.map((e) => (
+            <Pressable key={e} onPress={() => onChange(e)} disabled={disabled} accessibilityRole="button" accessibilityLabel={'اختيار الجهة ' + e}
+              style={{ paddingHorizontal: 12, height: 32, borderRadius: 999, justifyContent: 'center', backgroundColor: tint(Palette.cyan, 0.12), borderWidth: 1, borderColor: tint(Palette.cyan, 0.4) }}>
+              <Text style={[Type.caption, { color: Palette.cyan }]}>{e}</Text>
+            </Pressable>
+          ))}
+        </ScrollView>
+      ) : null}
+    </View>
+  );
+}
+
+/* ───────────── تعديل بيانات القضية ───────────── */
+export function EditCaseSheet({ item, session, visible, onClose, onDone, departments, isAdmin }: BaseProps & { departments: { id: string; name: string }[]; isAdmin: boolean }) {
+  const [f, setF] = useState<Record<string, string>>({});
+  const [reason, setReason] = useState('');
+  const [deptId, setDeptId] = useState<string | null>(null);
+  const [deptPicker, setDeptPicker] = useState(false);
+  const [entities, setEntities] = useState<string[]>([]);
+  const [saving, setSaving] = useState(false);
+  const id = item?.id;
+
+  useEffect(() => {
+    if (!item || !visible) return;
+    setF({
+      case_number: item.case_number, title: item.title, case_type: item.case_type, complainant: item.complainant ?? '', suspects: item.suspects ?? '',
+      incident_location: item.incident_location ?? '', incident_details: item.incident_details ?? '',
+      outgoing_entity: item.outgoing_entity ?? '', outgoing_number: item.outgoing_number ?? '', outgoing_date: isoDate(item.outgoing_date) ?? '', outgoing_subject: item.outgoing_subject ?? '',
+      incoming_entity: item.incoming_entity ?? '', incoming_number: item.incoming_number ?? '', incoming_date: isoDate(item.incoming_date) ?? '', incoming_subject: item.incoming_subject ?? '',
+    });
+    setReason(''); setDeptId(item.department_id);
+    listCaseEntities(session).then(setEntities).catch(() => setEntities([]));
+    // eslint-disable-next-line react-hooks/exhaustive-deps
+  }, [id, visible]);
+
+  const set = (k: string) => (v: string) => setF((p) => ({ ...p, [k]: v }));
+
+  const save = async () => {
+    if (!item) return;
+    const current: Record<string, string> = {
+      case_number: item.case_number, title: item.title, case_type: item.case_type, complainant: item.complainant ?? '', suspects: item.suspects ?? '',
+      incident_location: item.incident_location ?? '', incident_details: item.incident_details ?? '',
+      outgoing_entity: item.outgoing_entity ?? '', outgoing_number: item.outgoing_number ?? '', outgoing_date: isoDate(item.outgoing_date) ?? '', outgoing_subject: item.outgoing_subject ?? '',
+      incoming_entity: item.incoming_entity ?? '', incoming_number: item.incoming_number ?? '', incoming_date: isoDate(item.incoming_date) ?? '', incoming_subject: item.incoming_subject ?? '',
+    };
+    const patch: CasePatch = {};
+    for (const k of Object.keys(current)) {
+      if (k === 'case_number' && !isAdmin) continue;
+      if (norm(f[k]) !== norm(current[k])) (patch as Record<string, string>)[k] = f[k] ?? '';
+    }
+    const deptChanged = isAdmin && deptId && deptId !== item.department_id;
+    if (Object.keys(patch).length === 0 && !deptChanged) { Alert.alert('تنبيه', 'لا توجد تغييرات للحفظ'); return; }
+    if (!norm(f.title) || !norm(f.case_type) || !norm(f.case_number)) { Alert.alert('تنبيه', 'رقم القضية وعنوانها ونوعها مطلوبة'); return; }
+    if (deptChanged && !norm(reason)) { Alert.alert('تنبيه', 'سبب نقل القضية بين الأقسام مطلوب'); return; }
+    setSaving(true);
+    try {
+      if (Object.keys(patch).length > 0) await updateCase(session, item.id, patch, reason);
+      if (deptChanged && deptId) await transferCase(session, item.id, deptId, reason);
+      onDone(item.id, 'تم حفظ التعديلات'); onClose();
+    } catch (e) { Alert.alert('تعذر الحفظ', explainError(e)); onDone(item.id, ''); }
+    finally { setSaving(false); }
+  };
+
+  const deptName = departments.find((d) => d.id === deptId)?.name;
+  return (
+    <>
+      <Sheet visible={visible} onClose={onClose} title="تعديل بيانات القضية" subtitle={item ? 'قضية ' + item.case_number : ''}
+        footer={<>
+          <Btn label="حفظ التعديلات" icon={Check} onPress={save} loading={saving} style={{ flex: 1 }} />
+          <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
+        </>}>
+        {isAdmin
+          ? <Field label="رقم القضية *" value={f.case_number ?? ''} onChangeText={set('case_number')} editable={!saving} />
+          : <Field label="رقم القضية (يغيّره المدير فقط)" value={f.case_number ?? ''} editable={false} />}
+        <Field label="عنوان القضية *" value={f.title ?? ''} onChangeText={set('title')} editable={!saving} />
+        <Field label="نوع القضية *" value={f.case_type ?? ''} onChangeText={set('case_type')} editable={!saving} />
+        <Field label="المُبلغ / المجني عليه" value={f.complainant ?? ''} onChangeText={set('complainant')} editable={!saving} />
+        <Field label="المشتبه بهم" value={f.suspects ?? ''} onChangeText={set('suspects')} editable={!saving} />
+        <Field label="موقع الحادث" value={f.incident_location ?? ''} onChangeText={set('incident_location')} editable={!saving} />
+        <Field label="تفاصيل الواقعة" value={f.incident_details ?? ''} onChangeText={set('incident_details')} editable={!saving} multiline />
+        {isAdmin ? <SelectField label="القسم (نقل بين الأقسام، يتطلب سبباً)" value={deptName} placeholder="اختر القسم" onPress={() => setDeptPicker(true)} disabled={saving} /> : null}
+
+        <SectionTitle title="الصادر" top={6} />
+        <EntityField label="جهة الصادر" value={f.outgoing_entity ?? ''} onChange={set('outgoing_entity')} entities={entities} disabled={saving} />
+        <Field label="رقم الصادر" value={f.outgoing_number ?? ''} onChangeText={set('outgoing_number')} editable={!saving} />
+        <Field label="تاريخ الصادر (سنة-شهر-يوم)" value={f.outgoing_date ?? ''} onChangeText={set('outgoing_date')} editable={!saving} placeholder="2026-03-15" keyboardType="numbers-and-punctuation" />
+        <Field label="موضوع / ملاحظات الصادر" value={f.outgoing_subject ?? ''} onChangeText={set('outgoing_subject')} editable={!saving} multiline />
+
+        <SectionTitle title="الوارد" top={6} />
+        <EntityField label="جهة الوارد" value={f.incoming_entity ?? ''} onChange={set('incoming_entity')} entities={entities} disabled={saving} />
+        <Field label="رقم الوارد" value={f.incoming_number ?? ''} onChangeText={set('incoming_number')} editable={!saving} />
+        <Field label="تاريخ الوارد (سنة-شهر-يوم)" value={f.incoming_date ?? ''} onChangeText={set('incoming_date')} editable={!saving} placeholder="2026-03-15" keyboardType="numbers-and-punctuation" />
+        <Field label="موضوع / ملاحظات الوارد" value={f.incoming_subject ?? ''} onChangeText={set('incoming_subject')} editable={!saving} multiline />
+
+        <Field label="سبب التعديل (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} />
+      </Sheet>
+      <Sheet visible={deptPicker} onClose={() => setDeptPicker(false)} title="اختر القسم">
+        <View style={{ gap: 8 }}>
+          {departments.map((d) => (
+            <Card key={d.id} accent={d.id === deptId ? Palette.cyan : undefined} onPress={() => { setDeptId(d.id); setDeptPicker(false); }} label={d.name}>
+              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
+                <Text style={[Type.bodyLg, { color: Colors.textPrimary }]}>{d.name}</Text>
+                {d.id === deptId ? <Check color={Palette.cyan} size={18} /> : null}
+              </View>
+            </Card>
+          ))}
+        </View>
+      </Sheet>
+    </>
+  );
+}
+
+/* ───────────── تغيير الحالة (مع بيانات الصلح عند اختيار «متصالح عليها») ───────────── */
+export function StatusSheet({ item, session, visible, onClose, onDone }: BaseProps) {
+  const [sel, setSel] = useState<string>('');
+  const [reason, setReason] = useState('');
+  const [date, setDate] = useState('');
+  const [parties, setParties] = useState('');
+  const [notes, setNotes] = useState('');
+  const [saving, setSaving] = useState(false);
+  const id = item?.id;
+
+  useEffect(() => {
+    if (!item || !visible) return;
+    setSel(item.status); setReason('');
+    setDate(isoDate(item.settlement_date) ?? todayIso()); setParties(item.settlement_parties ?? ''); setNotes(item.settlement_notes ?? '');
+    // eslint-disable-next-line react-hooks/exhaustive-deps
+  }, [id, visible]);
+
+  const save = async () => {
+    if (!item) return;
+    if (sel === item.status) { Alert.alert('تنبيه', 'اختر حالة مختلفة عن الحالة الحالية'); return; }
+    if (sel === SETTLED_STATUS && !norm(date)) { Alert.alert('تنبيه', 'تاريخ الصلح مطلوب'); return; }
+    setSaving(true);
+    try {
+      await changeCaseStatus(session, item.id, sel, reason, sel === SETTLED_STATUS ? { date, parties, notes } : undefined);
+      onDone(item.id, 'تم تغيير الحالة إلى «' + sel + '»'); onClose();
+    } catch (e) { Alert.alert('تعذر تغيير الحالة', explainError(e)); onDone(item.id, ''); }
+    finally { setSaving(false); }
+  };
+
+  return (
+    <Sheet visible={visible} onClose={onClose} title="تغيير حالة القضية" subtitle={item ? 'قضية ' + item.case_number + ' • الحالية: ' + item.status : ''}
+      footer={<>
+        <Btn label="حفظ الحالة" icon={ArrowRightLeft} onPress={save} loading={saving} disabled={!item || sel === item.status} style={{ flex: 1 }} />
+        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
+      </>}>
+      <View style={{ gap: 8, marginBottom: 14 }}>
+        {CASE_STATUSES.map((st) => {
+          const on = sel === st; const c = statusColor(st);
+          return (
+            <Card key={st} accent={on ? c : undefined} onPress={() => setSel(st)} label={'اختيار الحالة ' + st}>
+              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
+                <Pill label={st} color={c} />
+                <Text style={[Type.caption, { color: Colors.textMuted }]}>
+                  {item?.status === st ? 'الحالة الحالية' : st === 'مغلقة' ? 'انتهاء الإجراءات' : st === SETTLED_STATUS ? 'انتهت بالصلح' : ''}
+                </Text>
+                {on ? <Check color={c} size={18} /> : <View style={{ width: 18 }} />}
+              </View>
+            </Card>
+          );
+        })}
+      </View>
+      {sel === SETTLED_STATUS ? (
+        <>
+          <SectionTitle title="بيانات الصلح" top={0} />
+          <Field label="تاريخ الصلح * (سنة-شهر-يوم)" value={date} onChangeText={setDate} editable={!saving} keyboardType="numbers-and-punctuation" />
+          <Field label="أطراف الصلح" value={parties} onChangeText={setParties} editable={!saving} />
+          <Field label="ملاحظات / تفاصيل الصلح" value={notes} onChangeText={setNotes} editable={!saving} multiline />
+        </>
+      ) : null}
+      <Field label="سبب / ملاحظة التغيير (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} />
+    </Sheet>
+  );
+}
+
+/* ───────────── تعديل بيانات الصلح ───────────── */
+export function SettlementSheet({ item, session, visible, onClose, onDone }: BaseProps) {
+  const [date, setDate] = useState(''); const [parties, setParties] = useState(''); const [notes, setNotes] = useState(''); const [reason, setReason] = useState('');
+  const [saving, setSaving] = useState(false);
+  const id = item?.id;
+  useEffect(() => {
+    if (!item || !visible) return;
+    setDate(isoDate(item.settlement_date) ?? ''); setParties(item.settlement_parties ?? ''); setNotes(item.settlement_notes ?? ''); setReason('');
+    // eslint-disable-next-line react-hooks/exhaustive-deps
+  }, [id, visible]);
+  const save = async () => {
+    if (!item) return;
+    if (!norm(date)) { Alert.alert('تنبيه', 'تاريخ الصلح مطلوب'); return; }
+    setSaving(true);
+    try { await updateCaseSettlement(session, item.id, { date, parties, notes }, reason); onDone(item.id, 'تم حفظ بيانات الصلح'); onClose(); }
+    catch (e) { Alert.alert('تعذر الحفظ', explainError(e)); onDone(item.id, ''); }
+    finally { setSaving(false); }
+  };
+  return (
+    <Sheet visible={visible} onClose={onClose} title="تعديل بيانات الصلح" subtitle={item ? 'قضية ' + item.case_number : ''}
+      footer={<>
+        <Btn label="حفظ بيانات الصلح" icon={Pencil} onPress={save} loading={saving} style={{ flex: 1 }} />
+        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
+      </>}>
+      <Field label="تاريخ الصلح * (سنة-شهر-يوم)" value={date} onChangeText={setDate} editable={!saving} keyboardType="numbers-and-punctuation" />
+      <Field label="أطراف الصلح" value={parties} onChangeText={setParties} editable={!saving} />
+      <Field label="ملاحظات / تفاصيل الصلح" value={notes} onChangeText={setNotes} editable={!saving} multiline />
+      <Field label="سبب التعديل (اختياري)" value={reason} onChangeText={setReason} editable={!saving} />
+    </Sheet>
+  );
+}
+
+/* ───────────── إحالة القضية إلى ضابط آخر ───────────── */
+export function ReferSheet({ item, session, visible, onClose, onDone }: BaseProps) {
+  const [officers, setOfficers] = useState<ReferralOfficer[] | null>(null);
+  const [failed, setFailed] = useState(false);
+  const [sel, setSel] = useState<string | null>(null);
+  const [reason, setReason] = useState('');
+  const [saving, setSaving] = useState(false);
+  const id = item?.id;
+
+  useEffect(() => {
+    if (!item || !visible) return;
+    setOfficers(null); setFailed(false); setSel(null); setReason('');
+    listReferralOfficers(session, item.id).then(setOfficers).catch((e) => { setFailed(true); Alert.alert('تنبيه', explainError(e)); });
+    // eslint-disable-next-line react-hooks/exhaustive-deps
+  }, [id, visible]);
+
+  const cur = officers?.find((o) => o.is_current);
+  const save = async () => {
+    if (!item || !sel) { Alert.alert('تنبيه', 'اختر الضابط الجديد'); return; }
+    setSaving(true);
+    try { await referCase(session, item.id, sel, reason); onDone(item.id, 'تمت إحالة القضية إلى الضابط الجديد'); onClose(); }
+    catch (e) { Alert.alert('تعذرت الإحالة', explainError(e)); onDone(item.id, ''); }
+    finally { setSaving(false); }
+  };
+
+  return (
+    <Sheet visible={visible} onClose={onClose} title="إحالة القضية إلى ضابط آخر" subtitle={item ? 'قضية ' + item.case_number + ' • الحالي: ' + (cur?.username ?? 'غير مسند') : ''}
+      footer={<>
+        <Btn label="إحالة القضية" icon={UserCog} onPress={save} loading={saving} disabled={!sel} style={{ flex: 1 }} />
+        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
+      </>}>
+      {officers === null && !failed ? <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>جارٍ تحميل الضباط…</Text> : null}
+      {officers && officers.length === 0 ? <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>لا يوجد ضباط مؤهلون لاستلام هذه القضية.</Text> : null}
+      <View style={{ gap: 8, marginBottom: 14 }}>
+        {(officers ?? []).map((o) => {
+          const on = sel === o.id;
+          return (
+            <Card key={o.id} accent={on ? Palette.cyan : undefined} onPress={o.is_current ? undefined : () => setSel(o.id)} label={'اختيار الضابط ' + o.username}>
+              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between', opacity: o.is_current ? 0.6 : 1 }}>
+                <View style={{ flex: 1 }}>
+                  <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{o.username}</Text>
+                  <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right' }]}>{roleLabel(o.role)}{o.department_name ? ' • ' + o.department_name : ''}</Text>
+                </View>
+                {o.is_current ? <Pill label="المسؤول حالياً" color={Palette.gold} /> : on ? <Check color={Palette.cyan} size={18} /> : null}
+              </View>
+            </Card>
+          );
+        })}
+      </View>
+      <Field label="سبب الإحالة (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} multiline />
+    </Sheet>
+  );
+}
diff --git a/src/database/audit-schema.ts b/src/database/audit-schema.ts
index 4222809..d66b9b9 100644
--- a/src/database/audit-schema.ts
+++ b/src/database/audit-schema.ts
@@ -17,7 +17,10 @@ const AUDIT_TABLE_FIELDS: Record<string, string[]> = {
     'case_number', 'title', 'complainant', 'suspects',
     'case_type', 'department_id', 'officer_id',
     'registration_date', 'incident_location',
-    'incident_details', 'status', 'created_by'
+    'incident_details', 'status', 'created_by',
+    'settlement_date', 'settlement_parties', 'settlement_notes',
+    'outgoing_entity', 'outgoing_number', 'outgoing_date', 'outgoing_subject',
+    'incoming_entity', 'incoming_number', 'incoming_date', 'incoming_subject'
   ],
   memos: [
     'memo_number', 'memo_type_id', 'memo_date',
diff --git a/src/database/db.ts b/src/database/db.ts
index 39ddeef..8b3fd14 100644
--- a/src/database/db.ts
+++ b/src/database/db.ts
@@ -5,7 +5,7 @@ import { FileMode } from 'expo-file-system';
 import { initAuditSchema } from './audit-schema';
 import { initSyncSchema } from './sync-schema';
 import { initPersonsSchema } from './persons-schema';
-import { initCaseHistorySchema } from '../modules/cases/cases-schema';
+import { initCaseHistorySchema, migrateCasesSchema } from '../modules/cases/cases-schema';
 import { initAttachmentsSchema } from '../modules/attachments/attachments-schema';
 import { fsFile } from '@/modules/backup/fs-uri'; // SECURECASEDESK_FILE_URI_FIX
 
@@ -415,6 +415,7 @@ export async function initDatabase() {
 
   // ===== المرحلة 3: سجل تعديل القضايا (للإلحاق فقط) =====
   await initCaseHistorySchema(database);
+  await migrateCasesSchema(database); // CASES_V2: أعمدة الصلح والصادر والوارد + الجهات + إجراء الإحالة (قبل التدقيق ليلتقط المشغلات الأعمدة الجديدة)
 
   // ===== v2.2 / وحدة المحتجزين / القسم 2: الأشخاص وفترات الاحتجاز (قبل التدقيق ليلتقط مشغلاتها) =====
   await initPersonsSchema(database);
diff --git a/src/modules/audit/audit-integration-tests.ts b/src/modules/audit/audit-integration-tests.ts
index 2f0b880..ebd559d 100644
--- a/src/modules/audit/audit-integration-tests.ts
+++ b/src/modules/audit/audit-integration-tests.ts
@@ -33,17 +33,17 @@ const ROLES = ['admin', 'investigator', 'viewer', 'detention_viewer'] as const;
 // القيمة المتوقعة لكل (دور، صلاحية). الصلاحيات غير المذكورة ممنوعة افتراضياً.
 const MATRIX: Record<string, Perm[]> = {
   admin: [
-    'dashboard.view', 'cases.view', 'cases.manage', 'memos.view', 'memos.manage',
+    'dashboard.view', 'cases.view', 'cases.manage', 'cases.add', 'cases.edit', 'cases.status', 'cases.refer', 'memos.view', 'memos.manage',
     'detainees.view', 'detainees.manage', 'detainees.correct', 'users.manage',
     'audit.view', 'audit.verify', 'audit.sync',
   ],
-  investigator: ['dashboard.view', 'cases.view', 'cases.manage', 'memos.view', 'memos.manage', 'detainees.view'],
+  investigator: ['dashboard.view', 'cases.view', 'cases.manage', 'cases.add', 'cases.edit', 'cases.status', 'cases.refer', 'memos.view', 'memos.manage', 'detainees.view'],
   viewer: ['dashboard.view', 'cases.view', 'memos.view', 'detainees.view'],
   detention_viewer: ['dashboard.view', 'detainees.view'],
 };
 
 const ALL_PERMS: Perm[] = [
-  'dashboard.view', 'cases.view', 'cases.manage', 'memos.view', 'memos.manage',
+  'dashboard.view', 'cases.view', 'cases.manage', 'cases.add', 'cases.edit', 'cases.status', 'cases.refer', 'memos.view', 'memos.manage',
   'detainees.view', 'detainees.manage', 'detainees.correct', 'users.manage',
   'audit.view', 'audit.verify', 'audit.sync',
 ];
diff --git a/src/modules/cases/cases-actions.ts b/src/modules/cases/cases-actions.ts
index 4015d0e..d3e7986 100644
--- a/src/modules/cases/cases-actions.ts
+++ b/src/modules/cases/cases-actions.ts
@@ -24,12 +24,14 @@ export interface CaseDeps {
 }
 
 export const ARCHIVED_STATUS = 'مؤرشفة';
-export const CASE_STATUSES = ['جديدة', 'قيد التحقيق', 'محالة', 'مغلقة'] as const; // المؤرشفة بالأرشفة فقط
-export const CLOSED_STATUSES: readonly string[] = ['مغلقة', ARCHIVED_STATUS];
+export const SETTLED_STATUS = 'متصالح عليها';
+// «مغلقة» = انتهاء الإجراءات، و«متصالح عليها» = انتهت بالصلح. حالتان منفصلتان حتى لا تضيع معلومة الصلح. المؤرشفة بالأرشفة فقط.
+export const CASE_STATUSES = ['جديدة', 'قيد التحقيق', 'محالة', 'مغلقة', SETTLED_STATUS] as const;
+export const CLOSED_STATUSES: readonly string[] = ['مغلقة', SETTLED_STATUS, ARCHIVED_STATUS]; // القضايا المنتهية
 
 export type CaseErrorCode =
   | 'NOT_FOUND' | 'ARCHIVED' | 'NOT_ARCHIVED' | 'NO_CHANGES' | 'INVALID' | 'REASON_REQUIRED'
-  | 'DEPARTMENT_INVALID' | 'OFFICER_INVALID' | 'DUPLICATE_NAME' | 'HAS_OPEN_CASES';
+  | 'DEPARTMENT_INVALID' | 'OFFICER_INVALID' | 'DUPLICATE_NAME' | 'HAS_OPEN_CASES' | 'NOT_SETTLED' | 'DUPLICATE_NUMBER';
 
 export class CaseActionError extends Error {
   constructor(public readonly code: CaseErrorCode, message?: string) {
@@ -40,18 +42,36 @@ export class CaseActionError extends Error {
 }
 
 interface CaseRow {
-  id: string; title: string; complainant: string | null; suspects: string | null; case_type: string;
+  id: string; case_number: string; title: string; complainant: string | null; suspects: string | null; case_type: string;
   department_id: string | null; officer_id: string | null; incident_location: string | null;
   incident_details: string | null; status: string;
+  settlement_date: number | null; settlement_parties: string | null; settlement_notes: string | null;
+  outgoing_entity: string | null; outgoing_number: string | null; outgoing_date: number | null; outgoing_subject: string | null;
+  incoming_entity: string | null; incoming_number: string | null; incoming_date: number | null; incoming_subject: string | null;
 }
 
-export const EDITABLE_FIELDS = ['title', 'complainant', 'suspects', 'case_type', 'incident_location', 'incident_details'] as const;
+// حقول الصادر والوارد (التواريخ تُدخل نصاً YYYY-MM-DD وتُخزَّن أرقاماً بالميلي ثانية).
+export const DOC_ENTITY_FIELDS = ['outgoing_entity', 'incoming_entity'] as const;
+export const DATE_FIELDS: readonly string[] = ['outgoing_date', 'incoming_date', 'settlement_date'];
+export const EDITABLE_FIELDS = [
+  'title', 'complainant', 'suspects', 'case_type', 'incident_location', 'incident_details',
+  'outgoing_entity', 'outgoing_number', 'outgoing_date', 'outgoing_subject',
+  'incoming_entity', 'incoming_number', 'incoming_date', 'incoming_subject',
+] as const;
 export type EditableField = (typeof EDITABLE_FIELDS)[number];
-export type CasePatch = Partial<Record<EditableField, string>>;
+// case_number: للمدير فقط (نطاق كامل) وبفحص تفرّد الرقم.
+export type CasePatch = Partial<Record<EditableField | 'case_number', string>>;
+
+export const SETTLEMENT_FIELDS = ['settlement_date', 'settlement_parties', 'settlement_notes'] as const;
+export type SettlementField = (typeof SETTLEMENT_FIELDS)[number];
+export type SettlementPatch = Partial<Record<SettlementField, string>>;
+
+export interface ReferralOfficer { id: string; username: string; role: string; department_name: string | null; is_current: boolean }
 
 export interface CaseHistoryItem {
   id: string; case_id: string; action: string; field_name: string; previous_value: string | null;
   new_value: string | null; reason: string | null; executed_by: string; executed_by_name: string | null; created_at: number;
+  previous_label?: string | null; new_label?: string | null; // اسم الضابط/القسم عندما يكون الحقل معرّفاً
 }
 
 const MAX_TITLE = 200;
@@ -67,6 +87,48 @@ function needReason(reason: string | undefined | null): string {
   return r;
 }
 
+const pad2 = (n: number) => String(n).padStart(2, '0');
+// التاريخ كنص ثابت للتخزين في السجل ولعرض النموذج (UTC لتفادي انزياح المنطقة الزمنية).
+export function isoDate(ms: number | null | undefined): string | null {
+  if (ms == null || !Number.isFinite(Number(ms))) return null;
+  const d = new Date(Number(ms));
+  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
+}
+const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
+// يقبل YYYY-MM-DD أو YYYY/MM/DD أو D/M/YYYY أو D-M-YYYY (وأرقاماً عربية). الفارغ = null. غير الصالح = INVALID.
+export function parseDateInput(v: unknown): number | null {
+  const raw = String(v ?? '').trim().replace(/[٠-٩]/g, (c) => String(AR_DIGITS.indexOf(c)));
+  if (!raw) return null;
+  let y: number; let m: number; let d: number;
+  let mt = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw);
+  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
+  else {
+    mt = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(raw);
+    if (!mt) throw new CaseActionError('INVALID', 'تاريخ غير صالح: ' + raw);
+    d = +mt[1]; m = +mt[2]; y = +mt[3];
+  }
+  const ms = Date.UTC(y, m - 1, d);
+  const chk = new Date(ms);
+  if (y < 1900 || y > 2200 || chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m - 1 || chk.getUTCDate() !== d)
+    throw new CaseActionError('INVALID', 'تاريخ غير صالح: ' + raw);
+  return ms;
+}
+// قيمة الحقل كنص للمقارنة والسجل (التواريخ ISO).
+function textOf(field: string, v: unknown): string | null {
+  if (DATE_FIELDS.includes(field)) return isoDate(v as number | null);
+  return clean(v);
+}
+// قيمة الإدخال → (نص السجل، القيمة المخزنة)
+function incoming(field: string, v: unknown): { text: string | null; stored: string | number | null } {
+  if (DATE_FIELDS.includes(field)) { const ms = parseDateInput(v); return { text: isoDate(ms), stored: ms }; }
+  const t = clean(v);
+  return { text: t, stored: t };
+}
+async function rememberEntity(deps: CaseDeps, name: string | null, userId: string, now: number): Promise<void> {
+  if (!name) return;
+  await deps.db.runAsync('INSERT OR IGNORE INTO case_entities (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [deps.uuid(), name, userId, now]);
+}
+
 // يحمّل القضية داخل نطاق المستخدم. خارج النطاق = NOT_FOUND (لا تسريب لوجودها).
 async function loadScoped(deps: CaseDeps, s: Session, caseId: string): Promise<{ row: CaseRow; scope: CaseScope }> {
   const scope = await resolveCaseScope(deps.db, s);
@@ -95,30 +157,73 @@ async function touch(deps: CaseDeps, caseId: string, set: string, args: unknown[
 }
 
 export async function updateCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, patch: CasePatch, reason?: string): Promise<void> {
-  const s = requirePerm(session, 'cases.manage');
-  for (const k of Object.keys(patch)) if (!(EDITABLE_FIELDS as readonly string[]).includes(k)) throw new CaseActionError('INVALID', 'حقل غير قابل للتعديل: ' + k);
+  const s = requirePerm(session, 'cases.edit');
+  const allowed: readonly string[] = [...EDITABLE_FIELDS, 'case_number'];
+  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw new CaseActionError('INVALID', 'حقل غير قابل للتعديل: ' + k);
   const why = clean(reason);
   await deps.db.withTransactionAsync(async () => {
-    const { row } = await loadScoped(deps, s, caseId);
+    const { row, scope } = await loadScoped(deps, s, caseId);
     assertActive(row);
     const now = deps.now();
-    const changes: { field: EditableField; prev: string | null; next: string | null }[] = [];
+    const changes: { field: string; prev: string | null; text: string | null; stored: string | number | null }[] = [];
+    if ('case_number' in patch) {
+      const next = clean(patch.case_number);
+      if (!next) throw new CaseActionError('INVALID', 'الحقل مطلوب: case_number');
+      if (next.length > 60) throw new CaseActionError('INVALID', 'النص أطول من المسموح: case_number');
+      if (next !== clean(row.case_number)) {
+        if (scope.kind !== 'all') throw new ForbiddenError('cases.edit_number'); // تغيير الرقم للمدير فقط
+        const dup = await deps.db.getFirstAsync<{ id: string }>('SELECT id FROM cases WHERE case_number = ? AND id <> ?', [next, caseId]);
+        if (dup) throw new CaseActionError('DUPLICATE_NUMBER');
+        changes.push({ field: 'case_number', prev: clean(row.case_number), text: next, stored: next });
+      }
+    }
     for (const field of EDITABLE_FIELDS) {
       if (!(field in patch)) continue;
-      const next = clean(patch[field]);
-      if ((field === 'title' || field === 'case_type') && !next) throw new CaseActionError('INVALID', 'الحقل مطلوب: ' + field);
-      if (next && next.length > (field === 'title' ? MAX_TITLE : MAX_TEXT)) throw new CaseActionError('INVALID', 'النص أطول من المسموح: ' + field);
-      const prev = clean(row[field]);
-      if (prev !== next) changes.push({ field, prev, next });
+      const inc = incoming(field, patch[field]);
+      if ((field === 'title' || field === 'case_type') && !inc.text) throw new CaseActionError('INVALID', 'الحقل مطلوب: ' + field);
+      const max = field === 'title' ? MAX_TITLE : field.endsWith('_entity') || field.endsWith('_number') ? 200 : MAX_TEXT;
+      if (inc.text && inc.text.length > max) throw new CaseActionError('INVALID', 'النص أطول من المسموح: ' + field);
+      const prev = textOf(field, (row as unknown as Record<string, unknown>)[field]);
+      if (prev !== inc.text) changes.push({ field, prev, text: inc.text, stored: inc.stored });
     }
     if (changes.length === 0) throw new CaseActionError('NO_CHANGES');
-    await touch(deps, caseId, changes.map((c) => c.field + ' = ?').join(', '), changes.map((c) => c.next), now);
-    for (const c of changes) await addHistory(deps, caseId, 'update', c.field, c.prev, c.next, why, s.userId, now);
+    await touch(deps, caseId, changes.map((c) => c.field + ' = ?').join(', '), changes.map((c) => c.stored), now);
+    for (const c of changes) await addHistory(deps, caseId, 'update', c.field, c.prev, c.text, why, s.userId, now);
+    for (const c of changes) if ((DOC_ENTITY_FIELDS as readonly string[]).includes(c.field)) await rememberEntity(deps, c.text, s.userId, now);
   });
 }
 
-export async function changeStatus(deps: CaseDeps, session: Session | null | undefined, caseId: string, status: string, reason?: string): Promise<void> {
-  const s = requirePerm(session, 'cases.manage');
+export interface SettlementInput { date?: string; parties?: string; notes?: string }
+
+// تُطبَّق بيانات الصلح داخل المعاملة نفسها: تُسجَّل في السجل كل حقل تغيّر (قيمته السابقة والجديدة).
+async function applySettlement(
+  deps: CaseDeps, caseId: string, row: CaseRow, input: SettlementInput, why: string | null, userId: string, now: number, defaultDate: boolean
+): Promise<void> {
+  const next: Record<SettlementField, { text: string | null; stored: string | number | null }> = {
+    settlement_date: incoming('settlement_date', input.date),
+    settlement_parties: incoming('settlement_parties', input.parties),
+    settlement_notes: incoming('settlement_notes', input.notes),
+  };
+  if (!next.settlement_date.stored && defaultDate && !row.settlement_date) {
+    const ms = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
+    next.settlement_date = { text: isoDate(ms), stored: ms };
+  }
+  for (const f of SETTLEMENT_FIELDS) {
+    if (f === 'settlement_date' && !next[f].stored && row.settlement_date) next[f] = { text: isoDate(row.settlement_date), stored: row.settlement_date }; // لا يُمسح التاريخ
+    if (f !== 'settlement_date' && input[f === 'settlement_parties' ? 'parties' : 'notes'] === undefined) next[f] = { text: textOf(f, row[f]), stored: row[f] }; // غير المُرسَل يبقى
+  }
+  if (next.settlement_parties.text && next.settlement_parties.text.length > MAX_TEXT) throw new CaseActionError('INVALID', 'النص أطول من المسموح: settlement_parties');
+  if (next.settlement_notes.text && next.settlement_notes.text.length > MAX_TEXT) throw new CaseActionError('INVALID', 'النص أطول من المسموح: settlement_notes');
+  const changed = SETTLEMENT_FIELDS.filter((f) => textOf(f, row[f]) !== next[f].text);
+  if (changed.length === 0) return;
+  await touch(deps, caseId, changed.map((f) => f + ' = ?').join(', '), changed.map((f) => next[f].stored), now);
+  for (const f of changed) await addHistory(deps, caseId, 'update', f, textOf(f, row[f]), next[f].text, why, userId, now);
+}
+
+export async function changeStatus(
+  deps: CaseDeps, session: Session | null | undefined, caseId: string, status: string, reason?: string, settlement?: SettlementInput
+): Promise<void> {
+  const s = requirePerm(session, 'cases.status');
   if (!(CASE_STATUSES as readonly string[]).includes(status)) throw new CaseActionError('INVALID', 'حالة غير مسموحة');
   const why = clean(reason);
   await deps.db.withTransactionAsync(async () => {
@@ -128,6 +233,25 @@ export async function changeStatus(deps: CaseDeps, session: Session | null | und
     const now = deps.now();
     await touch(deps, caseId, 'status = ?', [status], now);
     await addHistory(deps, caseId, 'status', 'status', row.status, status, why, s.userId, now);
+    // الصلح: تُحفظ تفاصيله وتبقى محفوظة حتى لو انتقلت القضية لاحقاً لحالة أخرى (لا فقدان معلومات).
+    if (status === SETTLED_STATUS) await applySettlement(deps, caseId, row, settlement ?? {}, why, s.userId, now, true);
+  });
+}
+
+// تعديل بيانات الصلح لقضية متصالَح عليها (يتطلب صلاحية التعديل).
+export async function updateSettlement(deps: CaseDeps, session: Session | null | undefined, caseId: string, patch: SettlementInput, reason?: string): Promise<void> {
+  const s = requirePerm(session, 'cases.edit');
+  const why = clean(reason);
+  await deps.db.withTransactionAsync(async () => {
+    const { row } = await loadScoped(deps, s, caseId);
+    assertActive(row);
+    if (row.status !== SETTLED_STATUS) throw new CaseActionError('NOT_SETTLED');
+    if (patch.date !== undefined && !clean(patch.date)) throw new CaseActionError('INVALID', 'تاريخ الصلح مطلوب');
+    const before = JSON.stringify([row.settlement_date, row.settlement_parties, row.settlement_notes]);
+    await applySettlement(deps, caseId, row, patch, why, s.userId, deps.now(), false);
+    const after = await deps.db.getFirstAsync<{ settlement_date: number | null; settlement_parties: string | null; settlement_notes: string | null }>(
+      'SELECT settlement_date, settlement_parties, settlement_notes FROM cases WHERE id = ?', [caseId]);
+    if (JSON.stringify([after?.settlement_date, after?.settlement_parties, after?.settlement_notes]) === before) throw new CaseActionError('NO_CHANGES');
   });
 }
 
@@ -207,12 +331,69 @@ export async function transferCase(deps: CaseDeps, session: Session | null | und
   });
 }
 
+async function checkOfficer(deps: CaseDeps, row: CaseRow, officerId: string): Promise<void> {
+  const o = await deps.db.getFirstAsync<{ role: string; is_active: number; department_id: string | null }>(
+    'SELECT role, is_active, department_id FROM users WHERE id = ?', [officerId]);
+  if (!o || Number(o.is_active) !== 1) throw new CaseActionError('OFFICER_INVALID', 'المستخدم غير موجود أو معطّل');
+  if (o.role !== 'investigator' && o.role !== 'admin') throw new CaseActionError('OFFICER_INVALID', 'الدور لا يسمح باستلام القضايا');
+  if (o.role === 'investigator' && (!o.department_id || o.department_id !== row.department_id))
+    throw new CaseActionError('OFFICER_INVALID', 'المحقق من قسم آخر');
+}
+
+// الضباط المسموح لهم باستلام القضية: مستخدمون فعّالون (محقق من قسم القضية أو مدير).
+export async function listReferralOfficers(deps: CaseDeps, session: Session | null | undefined, caseId: string): Promise<ReferralOfficer[]> {
+  const s = requirePerm(session, 'cases.refer');
+  const { row } = await loadScoped(deps, s, caseId);
+  const rows = await deps.db.getAllAsync<{ id: string; username: string; role: string; department_name: string | null }>(
+    `SELECT u.id, u.username, u.role, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id
+     WHERE COALESCE(u.is_active, 1) = 1 AND (u.role = 'admin' OR (u.role = 'investigator' AND u.department_id IS NOT NULL AND u.department_id = ?))
+     ORDER BY u.username ASC`, [row.department_id]);
+  return rows.map((r) => ({ ...r, is_current: r.id === row.officer_id }));
+}
+
+// إحالة القضية من ضابط إلى آخر: تنقل المسؤولية فعلياً (officer_id) وتُسجَّل في سجل القضية (السابق والجديد والسبب والمنفّذ والوقت).
+export async function referCase(deps: CaseDeps, session: Session | null | undefined, caseId: string, toOfficerId: string, reason?: string): Promise<void> {
+  const s = requirePerm(session, 'cases.refer');
+  const why = clean(reason);
+  if (!clean(toOfficerId)) throw new CaseActionError('OFFICER_INVALID', 'اختر الضابط الجديد');
+  await deps.db.withTransactionAsync(async () => {
+    const { row } = await loadScoped(deps, s, caseId);
+    assertActive(row);
+    if ((row.officer_id ?? null) === toOfficerId) throw new CaseActionError('NO_CHANGES');
+    await checkOfficer(deps, row, toOfficerId);
+    const now = deps.now();
+    await touch(deps, caseId, 'officer_id = ?', [toOfficerId], now);
+    await addHistory(deps, caseId, 'refer', 'officer_id', row.officer_id, toOfficerId, why, s.userId, now);
+  });
+}
+
+// الجهات المقترحة للصادر والوارد: النيابة + الأقسام + جهات الإيداع المعروفة + كل جهة كُتبت يدوياً وحُفظت. الكتابة اليدوية مسموحة دائماً.
+export async function listCaseEntities(deps: CaseDeps, session: Session | null | undefined): Promise<string[]> {
+  requirePerm(session, 'cases.view');
+  const out = new Map<string, string>();
+  const add = (n: unknown) => { const t = clean(n); if (t) { const k = t.toLowerCase(); if (!out.has(k)) out.set(k, t); } };
+  add('النيابة');
+  const sources = [
+    'SELECT name AS n FROM case_entities',
+    'SELECT name AS n FROM departments WHERE COALESCE(is_active, 1) = 1',
+    'SELECT DISTINCT detaining_authority AS n FROM detainees WHERE detaining_authority IS NOT NULL',
+  ];
+  for (const q of sources) {
+    try { for (const r of await deps.db.getAllAsync<{ n: string | null }>(q)) add(r.n); } catch { /* جدول غير متاح: يُتجاهل */ }
+  }
+  return [...out.values()].sort((a, b) => a.localeCompare(b, 'ar'));
+}
+
 export async function getCaseHistory(deps: CaseDeps, session: Session | null | undefined, caseId: string): Promise<CaseHistoryItem[]> {
   const s = requirePerm(session, 'cases.view');
   await loadScoped(deps, s, caseId);
   return deps.db.getAllAsync<CaseHistoryItem>(
     `SELECT h.id, h.case_id, h.action, h.field_name, h.previous_value, h.new_value, h.reason, h.executed_by,
-            u.username AS executed_by_name, h.created_at
+            u.username AS executed_by_name, h.created_at,
+            CASE h.field_name WHEN 'officer_id' THEN (SELECT username FROM users WHERE id = h.previous_value)
+                              WHEN 'department_id' THEN (SELECT name FROM departments WHERE id = h.previous_value) END AS previous_label,
+            CASE h.field_name WHEN 'officer_id' THEN (SELECT username FROM users WHERE id = h.new_value)
+                              WHEN 'department_id' THEN (SELECT name FROM departments WHERE id = h.new_value) END AS new_label
      FROM case_history h LEFT JOIN users u ON u.id = h.executed_by
      WHERE h.case_id = ? ORDER BY h.created_at, h.rowid`, [caseId]);
 }
diff --git a/src/modules/cases/cases-query.ts b/src/modules/cases/cases-query.ts
new file mode 100644
index 0000000..9cca5f4
--- /dev/null
+++ b/src/modules/cases/cases-query.ts
@@ -0,0 +1,63 @@
+// SECURECASEDESK_CASES_V2 — استعلامات القضايا (التصنيف/البحث/العدّادات) من قاعدة البيانات فعلياً وضمن نطاق القسم.
+// تُحقن الاعتماديات (db) فتعمل في التطبيق وفي اختبارات Node بالشيفرة نفسها.
+import { requirePerm, type Session } from '../../security/guard';
+import { resolveCaseScope, caseScopeSql } from '../../security/case-scope';
+import { ARCHIVED_STATUS, CLOSED_STATUSES } from './cases-actions';
+
+/* eslint-disable @typescript-eslint/no-explicit-any */
+export interface QueryDb {
+  getFirstAsync<T>(sql: string, params?: any): Promise<T | null>;
+  getAllAsync<T>(sql: string, params?: any): Promise<T[]>;
+}
+/* eslint-enable @typescript-eslint/no-explicit-any */
+
+export interface CaseListOptions {
+  query?: string;
+  includeArchived?: boolean;
+  // تصنيف: حالة واحدة بعينها، أو 'open' = كل القضايا غير المنتهية، أو 'closed_all' = كل المنتهية. فارغ/'all' = الكل.
+  status?: string | null;
+}
+
+function statusClause(status: string | null | undefined): { sql: string; args: string[] } {
+  if (!status || status === 'all') return { sql: '', args: [] };
+  if (status === 'open') return { sql: ' AND status NOT IN (' + CLOSED_STATUSES.map(() => '?').join(',') + ')', args: [...CLOSED_STATUSES] };
+  if (status === 'closed_all') return { sql: ' AND status IN (' + CLOSED_STATUSES.map(() => '?').join(',') + ')', args: [...CLOSED_STATUSES] };
+  return { sql: ' AND status = ?', args: [status] };
+}
+
+export async function queryCases<T>(db: QueryDb, session: Session | null | undefined, opt: CaseListOptions = {}): Promise<T[]> {
+  const s = requirePerm(session, 'cases.view');
+  const scope = await resolveCaseScope(db, s);
+  const f = caseScopeSql(scope, 'department_id');
+  let sql = 'SELECT * FROM cases WHERE ' + f.sql;
+  const args: string[] = [...f.args];
+  if (!opt.includeArchived) { sql += ' AND status <> ?'; args.push(ARCHIVED_STATUS); }
+  const st = statusClause(opt.status);
+  sql += st.sql; args.push(...st.args);
+  const q = (opt.query ?? '').trim();
+  if (q) { sql += ' AND (case_number LIKE ? OR title LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
+  return db.getAllAsync<T>(sql + ' ORDER BY created_at DESC', args);
+}
+
+export async function getCaseById<T>(db: QueryDb, session: Session | null | undefined, id: string): Promise<T | null> {
+  const s = requirePerm(session, 'cases.view');
+  const scope = await resolveCaseScope(db, s);
+  const f = caseScopeSql(scope, 'department_id');
+  return db.getFirstAsync<T>('SELECT * FROM cases WHERE id = ? AND ' + f.sql, [id, ...f.args]);
+}
+
+// عدّادات الحالات (للأزرار والإحصائيات): من القاعدة مباشرة ضمن النطاق، مع بحث اختياري.
+export async function caseStatusCounts(db: QueryDb, session: Session | null | undefined, query = '', includeArchived = false): Promise<Record<string, number>> {
+  const s = requirePerm(session, 'cases.view');
+  const scope = await resolveCaseScope(db, s);
+  const f = caseScopeSql(scope, 'department_id');
+  let sql = 'SELECT status, COUNT(*) AS n FROM cases WHERE ' + f.sql;
+  const args: string[] = [...f.args];
+  if (!includeArchived) { sql += ' AND status <> ?'; args.push(ARCHIVED_STATUS); }
+  const q = query.trim();
+  if (q) { sql += ' AND (case_number LIKE ? OR title LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
+  const rows = await db.getAllAsync<{ status: string; n: number }>(sql + ' GROUP BY status', args);
+  const out: Record<string, number> = {};
+  for (const r of rows) out[r.status] = Number(r.n);
+  return out;
+}
diff --git a/src/modules/cases/cases-schema.ts b/src/modules/cases/cases-schema.ts
index 9797ab6..7a1e51d 100644
--- a/src/modules/cases/cases-schema.ts
+++ b/src/modules/cases/cases-schema.ts
@@ -1,13 +1,28 @@
-// SECURECASEDESK_PHASE3_COMPLETION
+// SECURECASEDESK_PHASE3_COMPLETION + SECURECASEDESK_CASES_V2
 // سجل تعديل القضايا: للإلحاق فقط (لا تعديل ولا حذف) بمشغلات مثل correction_history.
-export interface CasesSchemaDb { execAsync(sql: string): Promise<void> }
+// v2 (تطوير القضايا): أعمدة الصلح والصادر والوارد على cases، وجدول الجهات المحفوظة، وإجراء «إحالة» في السجل.
+export interface CasesSchemaDb {
+  execAsync(sql: string): Promise<void>;
+  // اختياريان: يلزمان لـ migrateCasesSchema فقط (قاعدة التطبيق والاختبارات توفرهما).
+  getAllAsync?<T>(sql: string, params?: unknown[]): Promise<T[]>;
+  getFirstAsync?<T>(sql: string, params?: unknown[]): Promise<T | null>;
+}
 
-export async function initCaseHistorySchema(db: CasesSchemaDb): Promise<void> {
-  await db.execAsync(`
-    CREATE TABLE IF NOT EXISTS case_history (
+export const CASE_HISTORY_ACTIONS = ['update', 'status', 'archive', 'unarchive', 'assign', 'transfer', 'refer'] as const;
+
+// أعمدة v2 على جدول cases (كلها اختيارية؛ القضايا القديمة تبقى بقيم NULL).
+export const CASES_V2_COLUMNS: readonly (readonly [string, string])[] = [
+  ['settlement_date', 'INTEGER'], ['settlement_parties', 'TEXT'], ['settlement_notes', 'TEXT'],
+  ['outgoing_entity', 'TEXT'], ['outgoing_number', 'TEXT'], ['outgoing_date', 'INTEGER'], ['outgoing_subject', 'TEXT'],
+  ['incoming_entity', 'TEXT'], ['incoming_number', 'TEXT'], ['incoming_date', 'INTEGER'], ['incoming_subject', 'TEXT'],
+];
+
+function historyTableSql(name: string): string {
+  const actions = CASE_HISTORY_ACTIONS.map((a) => "'" + a + "'").join(',');
+  return `CREATE TABLE IF NOT EXISTS ${name} (
       id TEXT PRIMARY KEY,
       case_id TEXT NOT NULL,
-      action TEXT NOT NULL CHECK (action IN ('update','status','archive','unarchive','assign','transfer')),
+      action TEXT NOT NULL CHECK (action IN (${actions})),
       field_name TEXT NOT NULL,
       previous_value TEXT,
       new_value TEXT,
@@ -16,7 +31,12 @@ export async function initCaseHistorySchema(db: CasesSchemaDb): Promise<void> {
       created_at INTEGER NOT NULL,
       FOREIGN KEY (case_id) REFERENCES cases(id),
       FOREIGN KEY (executed_by) REFERENCES users(id)
-    );
+    );`;
+}
+
+export async function initCaseHistorySchema(db: CasesSchemaDb): Promise<void> {
+  await db.execAsync(`
+    ${historyTableSql('case_history')}
     CREATE INDEX IF NOT EXISTS idx_case_history_case ON case_history(case_id, created_at);
     CREATE TRIGGER IF NOT EXISTS trg_case_history_no_update
     BEFORE UPDATE ON case_history
@@ -26,3 +46,55 @@ export async function initCaseHistorySchema(db: CasesSchemaDb): Promise<void> {
     BEGIN SELECT RAISE(ABORT, 'سجل تعديل القضايا غير قابل للحذف'); END;
   `);
 }
+
+// ترحيل آمن وقابل للتكرار للقواعد القديمة. لا يحذف أي بيانات.
+export async function migrateCasesSchema(db: CasesSchemaDb): Promise<void> {
+  if (!db.getAllAsync || !db.getFirstAsync) throw new Error('migrateCasesSchema يتطلب getAllAsync و getFirstAsync');
+
+  // 1) أعمدة cases الجديدة (ALTER فقط، البيانات القديمة كما هي).
+  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(cases)');
+  if (cols.length === 0) return; // الجدول غير موجود بعد
+  const have = new Set(cols.map((c) => c.name));
+  let added = 0;
+  for (const [name, def] of CASES_V2_COLUMNS) {
+    if (!have.has(name)) { await db.execAsync(`ALTER TABLE cases ADD COLUMN ${name} ${def};`); added++; }
+  }
+  // مشغلات التدقيق تُنشأ بـ IF NOT EXISTS بقائمة أعمدة ثابتة؛ تُحذف لتُعاد بالقائمة الجديدة في initAuditSchema.
+  if (added > 0) {
+    await db.execAsync(`
+      DROP TRIGGER IF EXISTS audit_cases_insert;
+      DROP TRIGGER IF EXISTS audit_cases_update;
+      DROP TRIGGER IF EXISTS audit_cases_delete;
+    `);
+  }
+
+  // 2) جدول الجهات (النيابة/مراكز الشرطة/أي جهة تُكتب يدوياً) لإعادة اقتراحها لاحقاً.
+  await db.execAsync(`
+    CREATE TABLE IF NOT EXISTS case_entities (
+      id TEXT PRIMARY KEY,
+      name TEXT NOT NULL UNIQUE,
+      created_by TEXT,
+      created_at INTEGER NOT NULL
+    );
+  `);
+
+  // 3) سجل التعديل: السماح بإجراء «refer». قيد CHECK لا يُعدَّل في SQLite، فيُعاد بناء الجدول بنسخ كل الصفوف بترتيبها.
+  const h = await db.getFirstAsync<{ sql: string | null }>("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'case_history'");
+  if (h && h.sql && !h.sql.includes("'refer'")) {
+    try {
+      await db.execAsync(`
+        BEGIN IMMEDIATE;
+        ${historyTableSql('case_history_v2')}
+        INSERT INTO case_history_v2 (id, case_id, action, field_name, previous_value, new_value, reason, executed_by, created_at)
+          SELECT id, case_id, action, field_name, previous_value, new_value, reason, executed_by, created_at FROM case_history ORDER BY rowid;
+        DROP TABLE case_history;
+        ALTER TABLE case_history_v2 RENAME TO case_history;
+        COMMIT;
+      `);
+    } catch (e) {
+      try { await db.execAsync('ROLLBACK;'); } catch { /* لا معاملة مفتوحة */ }
+      throw e;
+    }
+    await initCaseHistorySchema(db); // الفهرس والمشغلات (حذف الجدول القديم أسقطها)
+  }
+}
diff --git a/src/modules/reports/reports-data.ts b/src/modules/reports/reports-data.ts
index 3162523..ca686ed 100644
--- a/src/modules/reports/reports-data.ts
+++ b/src/modules/reports/reports-data.ts
@@ -92,6 +92,23 @@ async function buildCaseFile(deps: ReportDeps, f: ReportFilters, can2: (p: Param
     ] },
     { type: 'text', heading: 'تفاصيل الحادثة', text: cell(c.incident_details) },
   ];
+  // CASES_V2: الصلح والصادر والوارد (تظهر فقط عند وجود بيانات، فلا يتغير تقرير القضايا القديمة)
+  const day = (v: unknown) => (v == null || v === '' ? '—' : new Date(Number(v)).toISOString().slice(0, 10).split('-').join('/'));
+  if (c.status === 'متصالح عليها' || c.settlement_date) {
+    sections.push({ type: 'kv', heading: 'بيانات الصلح', rows: [
+      { label: 'تاريخ الصلح', value: day(c.settlement_date) },
+      { label: 'أطراف الصلح', value: cell(c.settlement_parties) },
+      { label: 'ملاحظات الصلح', value: cell(c.settlement_notes) },
+    ] });
+  }
+  if (c.outgoing_entity || c.outgoing_number || c.outgoing_date || c.outgoing_subject || c.incoming_entity || c.incoming_number || c.incoming_date || c.incoming_subject) {
+    sections.push({ type: 'kv', heading: 'الصادر والوارد', rows: [
+      { label: 'جهة الصادر', value: cell(c.outgoing_entity) }, { label: 'رقم الصادر', value: cell(c.outgoing_number) },
+      { label: 'تاريخ الصادر', value: day(c.outgoing_date) }, { label: 'موضوع الصادر', value: cell(c.outgoing_subject) },
+      { label: 'جهة الوارد', value: cell(c.incoming_entity) }, { label: 'رقم الوارد', value: cell(c.incoming_number) },
+      { label: 'تاريخ الوارد', value: day(c.incoming_date) }, { label: 'موضوع الوارد', value: cell(c.incoming_subject) },
+    ] });
+  }
   let rowCount = 1;
 
   if (can2('memos.view')) {
diff --git a/src/security/permissions.ts b/src/security/permissions.ts
index 0d64f97..1cc6921 100644
--- a/src/security/permissions.ts
+++ b/src/security/permissions.ts
@@ -6,6 +6,10 @@ export type Permission =
   | 'dashboard.view'
   | 'cases.view'
   | 'cases.manage'
+  | 'cases.add'
+  | 'cases.edit'
+  | 'cases.status'
+  | 'cases.refer'
   | 'memos.view'
   | 'memos.manage'
   | 'detainees.view'
@@ -36,12 +40,13 @@ export const ROLES: { key: Role; label: string; description: string }[] = [
 // ملاحظة: صلاحيات المحقق والمشاهد مؤقتة وتحاكي ما يعمل الآن، وستُراجع في المرحلة 7.
 const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
   admin: [
-    'dashboard.view', 'cases.view', 'cases.manage', 'memos.view', 'memos.manage',
+    'dashboard.view', 'cases.view', 'cases.manage', 'cases.add', 'cases.edit', 'cases.status', 'cases.refer', 'memos.view', 'memos.manage',
     'detainees.view', 'detainees.manage', 'detainees.correct', 'users.manage', 'attachments.admin',
     'audit.view', 'audit.verify', 'audit.sync', 'backup.manage', 'ai.use', 'ai.manage',
   ],
   investigator: [
-    'dashboard.view', 'cases.view', 'cases.manage', 'memos.view', 'memos.manage', 'detainees.view', 'ai.use',
+    'dashboard.view', 'cases.view', 'cases.manage', 'cases.add', 'cases.edit', 'cases.status', 'cases.refer',
+    'memos.view', 'memos.manage', 'detainees.view', 'ai.use',
   ],
   viewer: ['dashboard.view', 'cases.view', 'memos.view', 'detainees.view', 'ai.use'],
   detention_viewer: ['dashboard.view', 'detainees.view'],
diff --git a/src/services/cases-actions.service.ts b/src/services/cases-actions.service.ts
index 36456a9..9936bf3 100644
--- a/src/services/cases-actions.service.ts
+++ b/src/services/cases-actions.service.ts
@@ -6,8 +6,8 @@ import type { Session } from '@/security/guard';
 import * as actions from '@/modules/cases/cases-actions';
 import * as depts from '@/modules/cases/departments-admin';
 
-export { CaseActionError, CASE_STATUSES, ARCHIVED_STATUS } from '@/modules/cases/cases-actions';
-export type { CasePatch, CaseHistoryItem } from '@/modules/cases/cases-actions';
+export { CaseActionError, CASE_STATUSES, ARCHIVED_STATUS, SETTLED_STATUS, CLOSED_STATUSES, isoDate } from '@/modules/cases/cases-actions';
+export type { CasePatch, CaseHistoryItem, SettlementInput, ReferralOfficer } from '@/modules/cases/cases-actions';
 export type { DepartmentRow } from '@/modules/cases/departments-admin';
 
 async function deps(): Promise<actions.CaseDeps> {
@@ -21,7 +21,11 @@ async function deps(): Promise<actions.CaseDeps> {
 
 type S = Session | null | undefined;
 export const updateCase = async (s: S, id: string, patch: actions.CasePatch, reason?: string) => actions.updateCase(await deps(), s, id, patch, reason);
-export const changeCaseStatus = async (s: S, id: string, status: string, reason?: string) => actions.changeStatus(await deps(), s, id, status, reason);
+export const changeCaseStatus = async (s: S, id: string, status: string, reason?: string, settlement?: actions.SettlementInput) => actions.changeStatus(await deps(), s, id, status, reason, settlement);
+export const updateCaseSettlement = async (s: S, id: string, patch: actions.SettlementInput, reason?: string) => actions.updateSettlement(await deps(), s, id, patch, reason);
+export const referCase = async (s: S, id: string, toOfficerId: string, reason?: string) => actions.referCase(await deps(), s, id, toOfficerId, reason);
+export const listReferralOfficers = async (s: S, id: string) => actions.listReferralOfficers(await deps(), s, id);
+export const listCaseEntities = async (s: S) => actions.listCaseEntities(await deps(), s);
 export const archiveCase = async (s: S, id: string, reason: string) => actions.archiveCase(await deps(), s, id, reason);
 export const unarchiveCase = async (s: S, id: string, reason: string) => actions.unarchiveCase(await deps(), s, id, reason);
 export const assignCase = async (s: S, id: string, officerId: string | null, reason?: string) => actions.assignCase(await deps(), s, id, officerId, reason);
diff --git a/src/services/cases.service.ts b/src/services/cases.service.ts
index 4c0dff9..9e2ec5d 100644
--- a/src/services/cases.service.ts
+++ b/src/services/cases.service.ts
@@ -2,6 +2,7 @@ import * as Crypto from 'expo-crypto';
 import { getDb } from '@/database/db';
 import { requirePerm, ForbiddenError, type Session } from '@/security/guard';
 import { resolveCaseScope, caseScopeSql } from '@/security/case-scope'; // SECURECASEDESK_FIX_L1_G1_G2
+import { queryCases, getCaseById, caseStatusCounts } from '@/modules/cases/cases-query';
 
 export interface CaseItem {
   id: string;
@@ -19,6 +20,18 @@ export interface CaseItem {
   created_by: string;
   created_at: number;
   updated_at: number;
+  // CASES_V2 (قد تكون null في القضايا القديمة)
+  settlement_date: number | null;
+  settlement_parties: string | null;
+  settlement_notes: string | null;
+  outgoing_entity: string | null;
+  outgoing_number: string | null;
+  outgoing_date: number | null;
+  outgoing_subject: string | null;
+  incoming_entity: string | null;
+  incoming_number: string | null;
+  incoming_date: number | null;
+  incoming_subject: string | null;
 }
 
 export interface CaseOption {
@@ -48,26 +61,23 @@ export class DuplicateCaseError extends Error {
 
 const DEFAULT_STATUS = 'جديدة';
 
+// status: حالة بعينها أو 'open' (غير المنتهية) أو 'closed_all' (المنتهية) أو 'all'. التصفية في قاعدة البيانات نفسها.
 export async function listCases(
   session: Session | null | undefined,
   query: string = '',
-  includeArchived: boolean = false
+  includeArchived: boolean = false,
+  status: string = 'all'
 ): Promise<CaseItem[]> {
-  const s = requirePerm(session, 'cases.view'); // قبل أي لمس لقاعدة البيانات
   const db = await getDb();
-  const scope = await resolveCaseScope(db, s); // L1: المحقق يرى قضايا قسمه فقط
-  const f0 = caseScopeSql(scope, 'department_id');
-  // الأرشفة: المؤرشفة تُخفى افتراضياً (لا حذف).
-  const f = includeArchived ? f0 : { sql: f0.sql + " AND status <> 'مؤرشفة'", args: f0.args };
-  const q = query.trim();
-  if (q) {
-    const like = '%' + q + '%';
-    return db.getAllAsync<CaseItem>(
-      'SELECT * FROM cases WHERE ' + f.sql + ' AND (case_number LIKE ? OR title LIKE ?) ORDER BY created_at DESC',
-      [...f.args, like, like]
-    );
-  }
-  return db.getAllAsync<CaseItem>('SELECT * FROM cases WHERE ' + f.sql + ' ORDER BY created_at DESC', f.args);
+  return queryCases<CaseItem>(db, session, { query, includeArchived, status }); // يفحص الصلاحية والنطاق قبل أي قراءة
+}
+
+export async function getCase(session: Session | null | undefined, id: string): Promise<CaseItem | null> {
+  return getCaseById<CaseItem>(await getDb(), session, id);
+}
+
+export async function getCaseCounts(session: Session | null | undefined, query: string = ''): Promise<Record<string, number>> {
+  return caseStatusCounts(await getDb(), session, query);
 }
 
 // لقائمة ربط المذكرات بالقضايا: يتطلب صلاحية عرض القضايا ويلتزم بنطاق القسم
@@ -87,7 +97,7 @@ export async function insertCase(
   session: Session | null | undefined,
   input: NewCaseInput
 ): Promise<string> {
-  const s = requirePerm(session, 'cases.manage');
+  const s = requirePerm(session, 'cases.add');
   const db = await getDb();
   // L1: المحقق لا يسجّل قضية إلا في قسمه، ومن لا قسم له لا يسجّل شيئاً
   const scope = await resolveCaseScope(db, s);
@@ -146,3 +156,16 @@ export async function listDepartmentOptions(
     'SELECT id, name FROM departments WHERE is_active = 1 AND ' + f.sql + ' ORDER BY name ASC', f.args
   );
 }
+
+// أسماء المستخدمين لمعرّفات محددة (لعرض الضابط المسؤول). تتطلب صلاحية عرض القضايا وتُرجع الأسماء المطلوبة فقط.
+export async function getUserNames(session: Session | null | undefined, ids: string[]): Promise<Record<string, string>> {
+  requirePerm(session, 'cases.view');
+  const uniq = [...new Set(ids.filter(Boolean))];
+  if (uniq.length === 0) return {};
+  const db = await getDb();
+  const rows = await db.getAllAsync<{ id: string; username: string }>(
+    'SELECT id, username FROM users WHERE id IN (' + uniq.map(() => '?').join(',') + ')', uniq);
+  const out: Record<string, string> = {};
+  for (const r of rows) out[r.id] = r.username;
+  return out;
+}
diff --git a/src/services/stats.service.ts b/src/services/stats.service.ts
index d9930e1..c622531 100644
--- a/src/services/stats.service.ts
+++ b/src/services/stats.service.ts
@@ -21,8 +21,8 @@ export async function getDashboardStats(
   if (can(s.role, 'cases.view')) {
     const cf = caseScopeSql(scope, 'department_id');
     const open = await db.getFirstAsync<{ count: number }>(
-      'SELECT COUNT(*) AS count FROM cases WHERE ' + cf.sql + ' AND status NOT IN (?, ?)',
-      [...cf.args, 'مغلقة', 'مؤرشفة']
+      'SELECT COUNT(*) AS count FROM cases WHERE ' + cf.sql + ' AND status NOT IN (?, ?, ?)',
+      [...cf.args, 'مغلقة', 'مؤرشفة', 'متصالح عليها']
     );
     const inv = await db.getFirstAsync<{ count: number }>(
       'SELECT COUNT(*) AS count FROM cases WHERE ' + cf.sql + ' AND status = ?',
diff --git a/tests/cases-actions.test.ts b/tests/cases-actions.test.ts
index 601b17a..e7e1592 100644
--- a/tests/cases-actions.test.ts
+++ b/tests/cases-actions.test.ts
@@ -4,9 +4,10 @@ import assert from 'node:assert/strict';
 import { NodeDb, uuid } from './helpers/node-env';
 import { initAuditSchema } from '../src/database/audit-schema';
 import { initSyncSchema, markRecordArchived, markRecordUnarchived } from '../src/database/sync-schema';
-import { initCaseHistorySchema } from '../src/modules/cases/cases-schema';
+import { initCaseHistorySchema, migrateCasesSchema } from '../src/modules/cases/cases-schema';
 import {
   updateCase, changeStatus, archiveCase, unarchiveCase, assignCase, transferCase, getCaseHistory,
+  updateSettlement, referCase, listReferralOfficers, listCaseEntities, SETTLED_STATUS, CLOSED_STATUSES, parseDateInput,
   CaseActionError, type CaseDeps, type CaseErrorCode,
 } from '../src/modules/cases/cases-actions';
 import { createDepartment, updateDepartment, setDepartmentActive, listDepartments } from '../src/modules/cases/departments-admin';
@@ -52,6 +53,7 @@ beforeEach(async () => {
       ('c2','2026/2','قضية ب','س','ص','احتيال','d2',NULL,1,NULL,NULL,'قيد التحقيق','u-admin',1,1);
   `);
   await initCaseHistorySchema(db as never);
+  await migrateCasesSchema(db as never);
   await initAuditSchema(db as never);
   await initSyncSchema(db as never);
 });
@@ -70,7 +72,7 @@ describe('updateCase', () => {
     assert.equal((await row('SELECT COUNT(*) n FROM case_history'))?.n, 0);
   });
   test('رقم القضية والحقول غير القابلة للتعديل مرفوضة، والحقول المطلوبة لا تُفرَّغ', async () => {
-    assert.equal(await code(updateCase(deps, ADMIN, 'c1', { case_number: 'x' } as never)), 'INVALID');
+    assert.equal(await code(updateCase(deps, ADMIN, 'c1', { created_by: 'x' } as never)), 'INVALID');
     assert.equal(await code(updateCase(deps, ADMIN, 'c1', { status: 'x' } as never)), 'INVALID');
     assert.equal(await code(updateCase(deps, ADMIN, 'c1', { title: '  ' })), 'INVALID');
     assert.equal(await code(updateCase(deps, ADMIN, 'c1', { title: 'ع'.repeat(201) })), 'INVALID');
@@ -242,3 +244,168 @@ describe('تماسك السجلات التاريخية', () => {
     assert.ok(Number(q?.n) >= 1);
   });
 });
+
+// ───────────── CASES_V2: الحالات والصلح والإحالة والصادر/الوارد والتصنيفات ─────────────
+import { queryCases, caseStatusCounts } from '../src/modules/cases/cases-query';
+
+describe('تغيير الحالة وتصنيفات القضايا', () => {
+  test('قيد التحقيق → مغلقة: تُحدَّث الحالة ويُسجَّل السابق والجديد والمنفّذ والتوقيت', async () => {
+    await changeStatus(deps, INV2, 'c2', 'مغلقة', 'انتهت الإجراءات');
+    assert.equal((await row('SELECT status FROM cases WHERE id=?', ['c2']))?.status, 'مغلقة');
+    const h = await row("SELECT action, previous_value, new_value, reason, executed_by, created_at FROM case_history WHERE case_id='c2'");
+    assert.deepEqual([h?.action, h?.previous_value, h?.new_value, h?.reason, h?.executed_by], ['status', 'قيد التحقيق', 'مغلقة', 'انتهت الإجراءات', 'u-inv2']);
+    assert.ok(Number(h?.created_at) > 0);
+  });
+  test('المتصالَح عليها حالة مستقلة عن المغلقة، وتفاصيل الصلح تُحفظ وتُسجَّل', async () => {
+    await changeStatus(deps, INV1, 'c1', SETTLED_STATUS, 'تم الصلح', { date: '2026-03-15', parties: 'أحمد وخالد', notes: 'صلح بحضور الوجهاء' });
+    const c = await row('SELECT * FROM cases WHERE id=?', ['c1']);
+    assert.equal(c?.status, 'متصالح عليها'); assert.notEqual(c?.status, 'مغلقة');
+    assert.equal(c?.settlement_date, Date.UTC(2026, 2, 15)); assert.equal(c?.settlement_parties, 'أحمد وخالد'); assert.equal(c?.settlement_notes, 'صلح بحضور الوجهاء');
+    const h = await rows("SELECT action, field_name, new_value FROM case_history WHERE case_id='c1' ORDER BY rowid");
+    assert.deepEqual(h.map((x) => [x.action, x.field_name, x.new_value]), [['status', 'status', 'متصالح عليها'], ['update', 'settlement_date', '2026-03-15'], ['update', 'settlement_parties', 'أحمد وخالد'], ['update', 'settlement_notes', 'صلح بحضور الوجهاء']]);
+  });
+  test('بلا تاريخ صلح يُسجَّل تاريخ العملية، والانتقال لحالة أخرى لا يمسح بيانات الصلح', async () => {
+    await changeStatus(deps, ADMIN, 'c1', SETTLED_STATUS, undefined, { parties: 'س وص' });
+    assert.notEqual((await row('SELECT settlement_date d FROM cases WHERE id=?', ['c1']))?.d, null); // الساعة في الاختبار قريبة من 1970 فيكون 0
+    await changeStatus(deps, ADMIN, 'c1', 'قيد التحقيق', 'نقض الصلح');
+    const c = await row('SELECT status, settlement_parties p FROM cases WHERE id=?', ['c1']);
+    assert.equal(c?.status, 'قيد التحقيق'); assert.equal(c?.p, 'س وص');
+  });
+  test('تعديل بيانات الصلح: يتطلب حالة صلح وصلاحية تعديل ويُسجَّل', async () => {
+    assert.equal(await code(updateSettlement(deps, ADMIN, 'c1', { notes: 'x' })), 'NOT_SETTLED');
+    await changeStatus(deps, ADMIN, 'c1', SETTLED_STATUS, undefined, { date: '2026-01-01', parties: 'أ' });
+    await updateSettlement(deps, INV1, 'c1', { notes: 'ملاحظة جديدة', parties: 'أ وب' }, 'استكمال');
+    const c = await row('SELECT settlement_parties p, settlement_notes n, settlement_date d FROM cases WHERE id=?', ['c1']);
+    assert.deepEqual([c?.p, c?.n, c?.d], ['أ وب', 'ملاحظة جديدة', Date.UTC(2026, 0, 1)]);
+    assert.equal(await code(updateSettlement(deps, INV1, 'c1', { notes: 'ملاحظة جديدة' })), 'NO_CHANGES');
+    assert.equal(await code(updateSettlement(deps, INV1, 'c1', { date: '' })), 'INVALID');
+    assert.equal(await code(updateSettlement(deps, VIEWER, 'c1', { notes: 'z' })), 'FORBIDDEN');
+    const h = await row("SELECT previous_value p, new_value n, reason r, executed_by e FROM case_history WHERE field_name='settlement_notes' ORDER BY rowid DESC LIMIT 1");
+    assert.deepEqual([h?.p, h?.n, h?.r, h?.e], [null, 'ملاحظة جديدة', 'استكمال', 'u-inv1']);
+  });
+  test('الأرشفة وفك الأرشفة تعيدان حالة «متصالح عليها» السابقة', async () => {
+    await changeStatus(deps, ADMIN, 'c1', SETTLED_STATUS, undefined, { date: '2026-01-01' });
+    await archiveCase(deps, ADMIN, 'c1', 'أرشفة'); await unarchiveCase(deps, ADMIN, 'c1', 'استرجاع');
+    assert.equal((await row('SELECT status FROM cases WHERE id=?', ['c1']))?.status, SETTLED_STATUS);
+  });
+  test('الصلاحيات: المطّلع والمشاهد وقسم آخر ممنوعون، وحالة غير معروفة مرفوضة', async () => {
+    for (const s of [VIEWER, DET, null]) assert.equal(await code(changeStatus(deps, s as never, 'c1', 'مغلقة')), 'FORBIDDEN');
+    assert.equal(await code(changeStatus(deps, INV2, 'c1', 'مغلقة')), 'NOT_FOUND');
+    assert.equal(await code(changeStatus(deps, ADMIN, 'c1', 'شيء')), 'INVALID');
+    assert.equal(await code(changeStatus(deps, ADMIN, 'c1', 'جديدة')), 'NO_CHANGES');
+  });
+  test('التصنيفات تُجلب من القاعدة: الكل/قيد التحقيق/المغلقة/المتصالح عليها/المنتهية/المفتوحة + العدّادات', async () => {
+    await db.execAsync(`INSERT INTO cases (id,case_number,title,case_type,department_id,registration_date,status,created_by,created_at,updated_at) VALUES
+      ('c3','2026/3','ج','س','d1',1,'مغلقة','u-admin',3,3),('c4','2026/4','د','س','d1',1,'متصالح عليها','u-admin',4,4),('c5','2026/5','هـ','س','d1',1,'مؤرشفة','u-admin',5,5)`);
+    const ids = async (status: string, s: Session = ADMIN) => (await queryCases<{ id: string }>(db, s, { status })).map((x) => x.id).sort();
+    assert.deepEqual(await ids('all'), ['c1', 'c2', 'c3', 'c4']);
+    assert.deepEqual(await ids('قيد التحقيق'), ['c2']);
+    assert.deepEqual(await ids('مغلقة'), ['c3']);
+    assert.deepEqual(await ids(SETTLED_STATUS), ['c4']);
+    assert.deepEqual(await ids('closed_all'), ['c3', 'c4']); // المؤرشفة مخفية افتراضياً
+    assert.deepEqual((await queryCases<{ id: string }>(db, ADMIN, { status: 'closed_all', includeArchived: true })).map((x) => x.id).sort(), ['c3', 'c4', 'c5']);
+    assert.deepEqual(await ids('open'), ['c1', 'c2']);
+    assert.deepEqual(await ids('all', INV1), ['c1', 'c3', 'c4']); // نطاق القسم محفوظ
+    assert.deepEqual(await caseStatusCounts(db, ADMIN), { 'جديدة': 1, 'قيد التحقيق': 1, 'مغلقة': 1, 'متصالح عليها': 1 });
+    assert.deepEqual((await queryCases<{ id: string }>(db, ADMIN, { query: '2026/4' })).map((x) => x.id), ['c4']);
+    assert.ok(CLOSED_STATUSES.includes(SETTLED_STATUS));
+    await changeStatus(deps, ADMIN, 'c2', 'مغلقة'); // تنتقل تلقائياً للتصنيف الجديد
+    assert.deepEqual(await ids('قيد التحقيق'), []); assert.deepEqual(await ids('مغلقة'), ['c2', 'c3']);
+    await assert.rejects(queryCases(db, DET, {}), ForbiddenError);
+  });
+});
+
+describe('إحالة القضية إلى ضابط آخر', () => {
+  test('تنقل المسؤولية فعلياً وتُسجَّل في السجل مع السابق والجديد والسبب والمنفّذ', async () => {
+    await assignCase(deps, ADMIN, 'c1', 'u-inv1');
+    await referCase(deps, INV1, 'c1', 'u-inv1b', 'تحويل لضغط العمل');
+    assert.equal((await row('SELECT officer_id o FROM cases WHERE id=?', ['c1']))?.o, 'u-inv1b');
+    const hist = await getCaseHistory(deps, ADMIN, 'c1');
+    const r = hist.find((x) => x.action === 'refer');
+    assert.deepEqual([r?.previous_value, r?.new_value, r?.reason, r?.executed_by_name, r?.previous_label, r?.new_label], ['u-inv1', 'u-inv1b', 'تحويل لضغط العمل', 'inv1', 'inv1', 'inv1b']);
+    assert.ok(Number(r?.created_at) > 0);
+  });
+  test('القائمة: مديرون ومحققو قسم القضية الفعّالون فقط، والسبب اختياري', async () => {
+    const list = await listReferralOfficers(deps, INV1, 'c1');
+    assert.deepEqual(list.map((o) => o.id).sort(), ['u-admin', 'u-inv1', 'u-inv1b']);
+    await referCase(deps, ADMIN, 'c1', 'u-admin');
+    assert.equal((await listReferralOfficers(deps, ADMIN, 'c1')).find((o) => o.id === 'u-admin')?.is_current, true);
+  });
+  test('الرفض: نفس الضابط، معطّل، قسم آخر، دور غير مؤهل، بلا صلاحية، قضية مؤرشفة', async () => {
+    await referCase(deps, ADMIN, 'c1', 'u-inv1');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', 'u-inv1')), 'NO_CHANGES');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', 'u-off')), 'OFFICER_INVALID');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', 'u-inv2')), 'OFFICER_INVALID');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', 'u-view')), 'OFFICER_INVALID');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', '')), 'OFFICER_INVALID');
+    for (const s of [VIEWER, DET, null]) assert.equal(await code(referCase(deps, s as never, 'c1', 'u-inv1b')), 'FORBIDDEN');
+    assert.equal(await code(referCase(deps, INV2, 'c1', 'u-inv1b')), 'NOT_FOUND');
+    await archiveCase(deps, ADMIN, 'c1', 'x');
+    assert.equal(await code(referCase(deps, ADMIN, 'c1', 'u-inv1b')), 'ARCHIVED');
+  });
+});
+
+describe('الصادر والوارد وتعديل القضايا', () => {
+  test('تسجيل صادر ووارد بجهات مكتوبة يدوياً، وتُحفظ الجهة الجديدة للاقتراح لاحقاً', async () => {
+    await updateCase(deps, INV1, 'c1', {
+      outgoing_entity: 'مركز شرطة المنصورة', outgoing_number: '15/ص', outgoing_date: '2026-02-10', outgoing_subject: 'طلب إحضار',
+      incoming_entity: 'نيابة الاستئناف', incoming_number: '٢٠/و', incoming_date: '12/02/2026', incoming_subject: 'رد',
+    }, 'تسجيل');
+    const c = await row('SELECT * FROM cases WHERE id=?', ['c1']);
+    assert.deepEqual([c?.outgoing_entity, c?.outgoing_number, c?.outgoing_date, c?.incoming_entity, c?.incoming_number, c?.incoming_date],
+      ['مركز شرطة المنصورة', '15/ص', Date.UTC(2026, 1, 10), 'نيابة الاستئناف', '٢٠/و', Date.UTC(2026, 1, 12)]);
+    const ents = await listCaseEntities(deps, INV1);
+    for (const n of ['النيابة', 'قسم أ', 'مركز شرطة المنصورة', 'نيابة الاستئناف']) assert.ok(ents.includes(n), n);
+    await updateCase(deps, ADMIN, 'c2', { outgoing_entity: 'مركز شرطة المنصورة' }); // لا تكرار
+    assert.equal((await row("SELECT COUNT(*) n FROM case_entities WHERE name='مركز شرطة المنصورة'"))?.n, 1);
+    const h = await row("SELECT previous_value p, new_value n FROM case_history WHERE case_id='c1' AND field_name='outgoing_date'");
+    assert.deepEqual([h?.p, h?.n], [null, '2026-02-10']);
+  });
+  test('تاريخ غير صالح يُرفض ولا يُكتب شيء (تراجع كامل)', async () => {
+    assert.equal(await code(updateCase(deps, ADMIN, 'c1', { title: 'جديد', outgoing_date: '2026-13-40' })), 'INVALID');
+    assert.equal((await row('SELECT title FROM cases WHERE id=?', ['c1']))?.title, 'قضية أ');
+    assert.equal((await row('SELECT COUNT(*) n FROM case_history'))?.n, 0);
+    assert.equal(parseDateInput('٢٠٢٦/٠٢/٠١'), Date.UTC(2026, 1, 1)); assert.equal(parseDateInput('  '), null);
+  });
+  test('رقم القضية: للمدير فقط وبفحص التكرار ويُسجَّل', async () => {
+    await updateCase(deps, ADMIN, 'c1', { case_number: '2026/99' }, 'تصحيح الرقم');
+    assert.equal((await row('SELECT case_number n FROM cases WHERE id=?', ['c1']))?.n, '2026/99');
+    assert.equal(await code(updateCase(deps, ADMIN, 'c1', { case_number: '2026/2' })), 'DUPLICATE_NUMBER');
+    assert.equal(await code(updateCase(deps, INV1, 'c1', { case_number: '2026/100' })), 'FORBIDDEN');
+    const h = await row("SELECT previous_value p, new_value n FROM case_history WHERE field_name='case_number'");
+    assert.deepEqual([h?.p, h?.n], ['2026/1', '2026/99']);
+  });
+  test('تعديل قضية قديمة (بلا أعمدة v2 سابقاً) ويُلتقط في سجل التدقيق العام بالقيم السابقة والجديدة', async () => {
+    await updateCase(deps, INV1, 'c1', { title: 'عنوان معدل' });
+    const q = await rows("SELECT operation_type o, previous_values p, new_values n FROM audit_event_queue WHERE entity_type='cases' AND operation_type='update'");
+    assert.ok(q.length >= 1);
+    assert.ok(String(q[q.length - 1].p).includes('قضية أ') && String(q[q.length - 1].n).includes('عنوان معدل'));
+    assert.ok(String(q[0].n).includes('settlement_date')); // المشغل يلتقط الأعمدة الجديدة
+  });
+});
+
+describe('ترحيل قاعدة قديمة (قبل CASES_V2)', () => {
+  test('يُبقي كل البيانات ويضيف الأعمدة ويقبل إجراء refer ويحافظ على حماية السجل', async () => {
+    const old = new NodeDb();
+    await old.execAsync(`
+      CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, is_active INTEGER DEFAULT 1, department_id TEXT);
+      CREATE TABLE cases (id TEXT PRIMARY KEY, case_number TEXT UNIQUE NOT NULL, title TEXT NOT NULL, complainant TEXT, suspects TEXT, case_type TEXT NOT NULL,
+        department_id TEXT, officer_id TEXT, registration_date INTEGER NOT NULL, incident_location TEXT, incident_details TEXT, status TEXT NOT NULL DEFAULT 'جديدة',
+        created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
+      INSERT INTO users VALUES ('u1','a','admin',1,NULL);
+      INSERT INTO cases VALUES ('k1','1/1','قديمة','س','ص','سرقة',NULL,NULL,1,NULL,NULL,'مغلقة','u1',1,1);
+      CREATE TABLE case_history (id TEXT PRIMARY KEY, case_id TEXT NOT NULL,
+        action TEXT NOT NULL CHECK (action IN ('update','status','archive','unarchive','assign','transfer')),
+        field_name TEXT NOT NULL, previous_value TEXT, new_value TEXT, reason TEXT, executed_by TEXT NOT NULL, created_at INTEGER NOT NULL);
+      INSERT INTO case_history VALUES ('h1','k1','status','status','جديدة','مغلقة',NULL,'u1',5),('h2','k1','update','title','أ','ب',NULL,'u1',6);
+    `);
+    await migrateCasesSchema(old as never); await migrateCasesSchema(old as never); // قابل للتكرار
+    const c = await old.getFirstAsync<Record<string, unknown>>("SELECT * FROM cases WHERE id='k1'");
+    assert.equal(c?.title, 'قديمة'); assert.equal(c?.status, 'مغلقة'); assert.equal(c?.settlement_date, null); assert.equal(c?.outgoing_entity, null);
+    assert.deepEqual((await old.getAllAsync<{ id: string }>('SELECT id FROM case_history ORDER BY rowid')).map((x) => x.id), ['h1', 'h2']);
+    await old.runAsync("INSERT INTO case_history VALUES ('h3','k1','refer','officer_id',NULL,'u1',NULL,'u1',7)");
+    await assert.rejects(old.runAsync("UPDATE case_history SET reason='x'"), /غير قابل للتعديل/);
+    await assert.rejects(old.runAsync('DELETE FROM case_history'), /غير قابل للحذف/);
+    assert.equal((await old.getFirstAsync<{ n: number }>("SELECT COUNT(*) n FROM sqlite_master WHERE name='case_entities'"))?.n, 1);
+  });
+});
diff --git a/tests/cases-migration-live.test.ts b/tests/cases-migration-live.test.ts
new file mode 100644
index 0000000..b8c5714
--- /dev/null
+++ b/tests/cases-migration-live.test.ts
@@ -0,0 +1,49 @@
+// CASES_V2: ترحيل قاعدة قديمة فيها مشغلات التدقيق والمزامنة فعلياً: المشغلات تُعاد بالأعمدة الجديدة، وسجل القضية يقبل «refer» ويُزامَن.
+import { test } from 'node:test';
+import assert from 'node:assert/strict';
+import { NodeDb } from './helpers/node-env';
+import { initAuditSchema } from '../src/database/audit-schema';
+import { initSyncSchema } from '../src/database/sync-schema';
+import { initCaseHistorySchema, migrateCasesSchema } from '../src/modules/cases/cases-schema';
+
+test('قاعدة قديمة كاملة (تدقيق + مزامنة) ← ترحيل ← إعادة تهيئة كما في initDatabase', async () => {
+  const db = new NodeDb();
+  await db.execAsync(`
+    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, role TEXT, is_active INTEGER DEFAULT 1, department_id TEXT);
+    CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT, description TEXT, is_active INTEGER DEFAULT 1, created_at INTEGER);
+    CREATE TABLE cases (id TEXT PRIMARY KEY, case_number TEXT UNIQUE NOT NULL, title TEXT NOT NULL, complainant TEXT, suspects TEXT, case_type TEXT NOT NULL,
+      department_id TEXT, officer_id TEXT, registration_date INTEGER NOT NULL, incident_location TEXT, incident_details TEXT, status TEXT NOT NULL DEFAULT 'جديدة',
+      created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
+    INSERT INTO users VALUES ('u1','admin','admin',1,NULL);
+    INSERT INTO cases VALUES ('k1','1/1','قديمة','س','ص','سرقة',NULL,NULL,1,NULL,NULL,'قيد التحقيق','u1',1,1);
+  `);
+  // الوضع القديم: جدول سجل بلا refer + مشغلات تدقيق/مزامنة بالقائمة القديمة
+  await db.execAsync(`CREATE TABLE case_history (id TEXT PRIMARY KEY, case_id TEXT NOT NULL,
+    action TEXT NOT NULL CHECK (action IN ('update','status','archive','unarchive','assign','transfer')), field_name TEXT NOT NULL,
+    previous_value TEXT, new_value TEXT, reason TEXT, executed_by TEXT NOT NULL, created_at INTEGER NOT NULL);`);
+  await initAuditSchema(db as never); await initSyncSchema(db as never);
+  const oldTrg = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name='audit_cases_update'");
+  assert.ok(oldTrg && !oldTrg.sql.includes('settlement_date'));
+
+  // تسلسل initDatabase الجديد
+  await initCaseHistorySchema(db as never);
+  await migrateCasesSchema(db as never);
+  await initAuditSchema(db as never); await initSyncSchema(db as never);
+
+  const newTrg = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name='audit_cases_update'");
+  assert.ok(newTrg?.sql.includes('settlement_date') && newTrg?.sql.includes('incoming_subject'));
+  const sync = await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='case_history'");
+  assert.ok(sync.some((t) => t.name === 'trg_sync_case_history_ai'), 'مشغل المزامنة أُعيد');
+  assert.ok(sync.some((t) => t.name === 'trg_case_history_no_update') && sync.some((t) => t.name === 'trg_case_history_no_delete'));
+
+  await db.runAsync("INSERT INTO case_history VALUES ('h1','k1','refer','officer_id','a','b','سبب','u1',9)");
+  const ops = await db.getAllAsync<{ entity: string }>("SELECT entity FROM sync_operations WHERE entity='case_history'");
+  assert.equal(ops.length, 1);
+
+  await db.runAsync("UPDATE cases SET status='متصالح عليها', settlement_date=5, settlement_parties='أ' WHERE id='k1'");
+  const ev = await db.getAllAsync<{ new_values: string }>("SELECT new_values FROM audit_event_queue WHERE entity_type='cases' AND operation_type='update'");
+  assert.ok(ev.length === 1 && ev[0].new_values.includes('"settlement_parties":"أ"'));
+  // التشغيل المتكرر (إعادة فتح التطبيق) لا يفعل شيئاً ولا يكسر
+  await initCaseHistorySchema(db as never); await migrateCasesSchema(db as never);
+  assert.equal((await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM case_history'))?.n, 1);
+});
CASES_V2_PATCH_EOF

apply_check() {
  if command -v git >/dev/null 2>&1; then git apply --check --whitespace=nowarn "$PATCH_FILE"
  elif command -v patch >/dev/null 2>&1; then patch -p1 --dry-run -s < "$PATCH_FILE"
  else echo "❌ يلزم وجود git أو patch." >&2; return 2; fi
}
if ! apply_check; then
  echo "❌ تعذّر تطبيق التعديلات: ملفات مشروعك مختلفة عن النسخة التي بُني عليها السكربت. لم يتم تغيير أي ملف." >&2
  echo "   أرسل لي الملفات الحالية (أو نسخة المشروع الأحدث) وسأعدّل السكربت." >&2; exit 1
fi

BK=".backup-cases-v2-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BK"
for f in package.json "src/app/(tabs)/cases.tsx" "src/app/(tabs)/users.tsx" src/database/audit-schema.ts src/database/db.ts \
  src/modules/audit/audit-integration-tests.ts src/modules/cases/cases-actions.ts src/modules/cases/cases-schema.ts \
  src/modules/reports/reports-data.ts src/security/permissions.ts src/services/cases-actions.service.ts \
  src/services/cases.service.ts src/services/stats.service.ts tests/cases-actions.test.ts; do
  if [ -f "$f" ]; then mkdir -p "$BK/$(dirname "$f")"; cp "$f" "$BK/$f"; fi
done

if command -v git >/dev/null 2>&1; then git apply --whitespace=nowarn "$PATCH_FILE"; else patch -p1 -s < "$PATCH_FILE"; fi

echo "✅ تم تطبيق القسم الأول (القضايا). نسخة احتياطية في: $BK"
echo "   الاختبارات:  npm run test:cases-actions && npm run test:cases-migration"
echo "   ثم شغّل التطبيق؛ الترحيل (أعمدة الصلح والصادر والوارد + الجهات + إجراء الإحالة) يتم تلقائياً وآمناً عند أول فتح."
