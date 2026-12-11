// SECURECASEDESK_PHASE9_S2 + SECURECASEDESK_UI_V3 — شاشة القضايا: لوحة إحصائيات + فلاتر + بطاقات + تفاصيل بتبويبات.
// المنطق والصلاحيات وخدمات البيانات كما كانت؛ التغيير في العرض فقط (مع عرض سجل التعديلات للقراءة).
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { View, Text, FlatList, Alert, Pressable } from 'react-native';
import {
  FolderOpen, FolderPlus, FolderCheck, AlertTriangle, Layers, Building2, Tag, CalendarDays, RefreshCw,
  UserRound, MapPin, ArrowUpDown, History, Paperclip, Check, Pencil, ArrowRightLeft, Archive, ArchiveRestore, UserCog,
  Users, Inbox, ArrowUpRight, FileText,
} from 'lucide-react-native';
import { Colors, Palette, Type } from '@/constants/theme';
import { ROW } from '@/constants/rtl';
import { AttachmentsButton } from '@/components/attachments/AttachmentsSheet';
import { useAuth } from '@/context/AuthContext';
import { can } from '@/security/permissions';
import { ForbiddenError, type Session } from '@/security/guard';
import { listCases, getCase, getCaseCounts, getUserNames, listDepartmentOptions, insertCase, DuplicateCaseError, type CaseItem } from '@/services/cases.service';
import { EditCaseSheet, StatusSheet, SettlementSheet, ReferSheet, statusColor } from '@/components/cases/CaseActionSheets';
import { getCaseHistory, type CaseHistoryItem } from '@/services/cases-actions.service';
import { ARCHIVED_STATUS, CLOSED_STATUSES, SETTLED_STATUS, isoDate } from '@/modules/cases/cases-actions';
import {
  Screen, PageHeader, IconBtn, Card, Pill, MetaItem, StatStrip, SearchField, FilterChips, Btn, Field, SelectField,
  Sheet, ListSkeleton, SectionTitle, type MiniStat, type ChipOpt,
} from '@/components/ui/Kit';
import { Timeline, CompareRow, type TimelineItem } from '@/components/ui/Timeline';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { FadeIn } from '@/components/ui/Motion';
import CaseCorrespondenceList from '@/components/correspondence/CaseCorrespondenceList'; // SECURECASEDESK_CORRESPONDENCE_V1

interface DepartmentItem { id: string; name: string }
type SortMode = 'newest' | 'oldest' | 'number';

const SORT_LABEL: Record<SortMode, string> = { newest: 'الأحدث تحديثاً', oldest: 'الأقدم', number: 'رقم القضية' };
const NEXT_SORT: Record<SortMode, SortMode> = { newest: 'oldest', oldest: 'number', number: 'newest' };

const fmtDay = (ms: number | null | undefined) => { const d = isoDate(ms); return d ? d.split('-').join('/') : '—'; }; // تواريخ الصلح والصادر والوارد (يوم فقط، بلا انزياح منطقة زمنية)
const fmtDate = (ts: number | null | undefined) =>
  ts ? new Date(ts).toLocaleDateString('ar-YE', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
const fmtDateTime = (ts: number) =>
  new Date(ts).toLocaleDateString('ar-YE', { year: 'numeric', month: 'short', day: 'numeric' }) + ' • ' +
  new Date(ts).toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' });

const FIELD_LABEL: Record<string, string> = {
  title: 'العنوان', complainant: 'المُبلغ / المجني عليه', suspects: 'المشتبه بهم', case_type: 'نوع القضية',
  incident_location: 'موقع الحادث', incident_details: 'تفاصيل الواقعة', status: 'الحالة',
  officer_id: 'المسؤول عن القضية', department_id: 'القسم', case_number: 'رقم القضية',
  settlement_date: 'تاريخ الصلح', settlement_parties: 'أطراف الصلح', settlement_notes: 'ملاحظات الصلح',
  outgoing_entity: 'جهة الصادر', outgoing_number: 'رقم الصادر', outgoing_date: 'تاريخ الصادر', outgoing_subject: 'موضوع الصادر',
  incoming_entity: 'جهة الوارد', incoming_number: 'رقم الوارد', incoming_date: 'تاريخ الوارد', incoming_subject: 'موضوع الوارد',
};
const ACTION_LOOK: Record<string, { label: string; icon: React.ElementType; color: string }> = {
  update: { label: 'تعديل بيانات', icon: Pencil, color: Palette.gold },
  status: { label: 'تغيير الحالة', icon: ArrowRightLeft, color: Palette.cyan },
  archive: { label: 'أرشفة', icon: Archive, color: Colors.textMuted },
  unarchive: { label: 'إلغاء الأرشفة', icon: ArchiveRestore, color: Palette.green },
  assign: { label: 'إسناد', icon: UserCog, color: Palette.purple },
  transfer: { label: 'نقل بين الأقسام', icon: ArrowRightLeft, color: Palette.blue },
  refer: { label: 'إحالة إلى ضابط آخر', icon: UserCog, color: Palette.cyan },
};

/* ───────────── بطاقة القضية ───────────── */
const CaseCard = React.memo(function CaseCard({ item, dept, index, onOpen }: { item: CaseItem; dept: string; index: number; onOpen: (c: CaseItem) => void }) {
  const color = statusColor(item.status);
  return (
    <FadeIn delay={Math.min(index, 8) * 40}>
      <Card accent={color} onPress={() => onOpen(item)} label={'فتح تفاصيل القضية ' + item.case_number}>
        <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={[Type.h3, { color: Palette.cyan, fontFamily: 'Cairo_800ExtraBold' }]}>{item.case_number}</Text>
          <Pill label={item.status} color={color} />
        </View>
        <Text style={[Type.h2, { color: Colors.textPrimary, textAlign: 'right', marginTop: 2 }]} numberOfLines={2}>{item.title}</Text>
        <View style={{ flexDirection: ROW, flexWrap: 'wrap', rowGap: 8, columnGap: 12, marginTop: 10 }}>
          <MetaItem icon={Building2} label="القسم" value={dept} />
          <MetaItem icon={Tag} label="نوع القضية" value={item.case_type} />
          <MetaItem icon={CalendarDays} label="تاريخ التسجيل" value={fmtDate(item.registration_date)} />
          <MetaItem icon={RefreshCw} label="آخر تحديث" value={fmtDate(item.updated_at)} />
        </View>
        {item.incident_details ? (
          <Text style={[Type.body, { color: Colors.textSecondary, textAlign: 'right', marginTop: 10 }]} numberOfLines={2}>{item.incident_details}</Text>
        ) : null}
        <View style={{ marginTop: 6 }}>
          <AttachmentsButton entityType="case" entityId={item.id} title={'مرفقات القضية ' + item.case_number} />
        </View>
      </Card>
    </FadeIn>
  );
});

/* ───────────── تفاصيل القضية ───────────── */
type DetailTab = 'overview' | 'people' | 'docs' | 'history' | 'files';
type CaseAction = 'edit' | 'status' | 'settlement' | 'refer';
const Row = ({ children }: { children: React.ReactNode }) => <View style={{ flexDirection: ROW, flexWrap: 'wrap', rowGap: 12, columnGap: 12 }}>{children}</View>;

function CaseDetails({ item, dept, officerName, session, canEdit, canStatus, canRefer, historyVersion, onAction, onClose }: {
  item: CaseItem | null; dept: string; officerName: string; session: Session | null;
  canEdit: boolean; canStatus: boolean; canRefer: boolean; historyVersion: number;
  onAction: (a: CaseAction) => void; onClose: () => void;
}) {
  const { user: authUser } = useAuth();
  const role = authUser?.role;
  const [tab, setTab] = useState<DetailTab>('overview');
  const [history, setHistory] = useState<CaseHistoryItem[] | null>(null);
  const [hErr, setHErr] = useState(false);
  const id = item?.id;

  useEffect(() => { setTab('overview'); setHistory(null); setHErr(false); }, [id]);
  useEffect(() => { setHistory(null); setHErr(false); }, [historyVersion]); // بعد أي إجراء: يُعاد تحميل السجل
  const loadHistory = useCallback(async () => {
    if (!id) return;
    setHErr(false);
    try { setHistory(await getCaseHistory(session, id)); }
    catch (e) { setHistory(null); if (!(e instanceof ForbiddenError)) console.error('[cases] history error:', e); setHErr(true); }
  }, [id, session]);
  useEffect(() => { if (tab === 'history' && history === null && !hErr) void loadHistory(); }, [tab, history, hErr, loadHistory]);

  const tabs: ChipOpt<DetailTab>[] = [
    { key: 'overview', label: 'نظرة عامة' }, { key: 'people', label: 'الأشخاص' }, { key: 'docs', label: 'الصادر والوارد' },
    { key: 'history', label: 'سجل التعديلات', count: history?.length }, { key: 'files', label: 'المرفقات' },
  ];
  const color = item ? statusColor(item.status) : Palette.blue;
  const archived = item?.status === ARCHIVED_STATUS;

  const timeline: TimelineItem[] = (history ?? []).slice().reverse().map((h) => {
    const look = ACTION_LOOK[h.action] ?? { label: h.action, icon: History, color: Palette.cyan };
    return {
      key: h.id, icon: look.icon, color: look.color, title: look.label,
      subtitle: (h.executed_by_name ?? '—') + (h.reason ? ' • السبب: ' + h.reason : ''),
      time: fmtDateTime(h.created_at),
      extra: <CompareRow label={FIELD_LABEL[h.field_name] ?? h.field_name} from={h.previous_label ?? h.previous_value} to={h.new_label ?? h.new_value} />,
    };
  });

  const docBlock = (title: string, icon: React.ElementType, col: string, e: string | null, n: string | null, d: number | null, subj: string | null) => (
    <Card accent={col}>
      <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8, marginBottom: 10 }}>
        {React.createElement(icon, { color: col, size: 18 })}
        <Text style={[Type.h3, { color: Colors.textPrimary }]}>{title}</Text>
      </View>
      <Row>
        <MetaItem icon={Building2} label={'جهة ' + title} value={e || '—'} color={col} />
        <MetaItem icon={Layers} label={'رقم ' + title} value={n || '—'} color={col} />
        <MetaItem icon={CalendarDays} label={'تاريخ ' + title} value={fmtDay(d)} color={col} />
      </Row>
      <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>الموضوع / الملاحظات</Text>
      <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{subj || '—'}</Text>
    </Card>
  );

  return (
    <Sheet visible={!!item} onClose={onClose} title={item ? 'قضية ' + item.case_number : ''} subtitle={item?.title}>
      {item ? (
        <>
          <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <Pill label={item.status} color={color} />
            <Text style={[Type.caption, { color: Colors.textMuted }]}>آخر تحديث: {fmtDate(item.updated_at)}</Text>
          </View>
          {!archived && (canEdit || canStatus || canRefer) ? (
            <View style={{ flexDirection: ROW, flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              {canEdit ? <Btn label="تعديل" icon={Pencil} variant="ghost" onPress={() => onAction('edit')} /> : null}
              {canStatus ? <Btn label="تغيير الحالة" icon={ArrowRightLeft} variant="ghost" onPress={() => onAction('status')} /> : null}
              {canRefer ? <Btn label="إحالة القضية إلى ضابط آخر" icon={UserCog} variant="ghost" onPress={() => onAction('refer')} /> : null}
            </View>
          ) : null}
          <View style={{ marginHorizontal: -18, marginBottom: 14 }}><FilterChips options={tabs} value={tab} onChange={setTab} /></View>

          {tab === 'overview' ? (
            <View style={{ gap: 12 }}>
              <Card>
                <Row>
                  <MetaItem icon={Layers} label="رقم القضية" value={item.case_number} />
                  <MetaItem icon={Tag} label="نوع القضية" value={item.case_type} />
                  <MetaItem icon={Building2} label="القسم" value={dept} />
                  <MetaItem icon={UserCog} label="الضابط المسؤول" value={officerName} />
                  <MetaItem icon={CalendarDays} label="تاريخ التسجيل" value={fmtDate(item.registration_date)} />
                  <MetaItem icon={MapPin} label="موقع الحادث" value={item.incident_location || '—'} />
                  <MetaItem icon={RefreshCw} label="آخر تحديث" value={fmtDate(item.updated_at)} />
                </Row>
                <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 14 }]}>ملخص الواقعة</Text>
                <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{item.incident_details || 'لا توجد تفاصيل مسجلة.'}</Text>
              </Card>
              {item.status === SETTLED_STATUS || item.settlement_date ? (
                <Card accent={Palette.gold}>
                  <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
                      <Users color={Palette.gold} size={18} />
                      <Text style={[Type.h3, { color: Colors.textPrimary }]}>بيانات الصلح</Text>
                    </View>
                    {canEdit && item.status === SETTLED_STATUS && !archived ? <Btn label="تعديل الصلح" icon={Pencil} variant="ghost" onPress={() => onAction('settlement')} /> : null}
                  </View>
                  <Row>
                    <MetaItem icon={CalendarDays} label="تاريخ الصلح" value={fmtDay(item.settlement_date)} color={Palette.gold} />
                    <MetaItem icon={Users} label="أطراف الصلح" value={item.settlement_parties || 'غير مسجلة'} color={Palette.gold} />
                  </Row>
                  <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>ملاحظات / تفاصيل الصلح</Text>
                  <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{item.settlement_notes || '—'}</Text>
                  {item.status !== SETTLED_STATUS ? <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 8 }]}>محفوظة من صلح سابق؛ حالة القضية الحالية: {item.status}.</Text> : null}
                </Card>
              ) : null}
            </View>
          ) : null}

          {tab === 'people' ? (
            <View style={{ gap: 12 }}>
              <Card accent={Palette.blue}>
                <MetaItem icon={UserRound} label="المُبلغ / المجني عليه" value={item.complainant || 'غير مسجل'} color={Palette.blue} />
              </Card>
              <Card accent={Palette.red}>
                <MetaItem icon={UserRound} label="المشتبه بهم" value={item.suspects || 'غير مسجل'} color={Palette.red} />
              </Card>
              <Card accent={Palette.cyan}>
                <MetaItem icon={UserCog} label="الضابط المسؤول عن القضية" value={officerName} color={Palette.cyan} />
              </Card>
            </View>
          ) : null}

          {tab === 'docs' ? (
            <View style={{ gap: 12 }}>
              {/* SECURECASEDESK_CORRESPONDENCE_V1: المعاملات الآن في جدول مستقل (عدد غير محدود)؛ الحقول القديمة تُعرض فقط إن بقيت فيها بيانات. */}
              <CaseCorrespondenceList caseId={item.id} session={session} role={role} onNavigate={onClose} />
              {item.outgoing_entity || item.outgoing_number || item.outgoing_subject || item.outgoing_date != null || item.incoming_entity || item.incoming_number || item.incoming_subject || item.incoming_date != null ? (
                <View style={{ gap: 12 }}>
                  <SectionTitle title="بيانات قديمة (قبل نظام الصادر والوارد)" top={8} />
                  {docBlock('الصادر', ArrowUpRight, Palette.blue, item.outgoing_entity, item.outgoing_number, item.outgoing_date, item.outgoing_subject)}
                  {docBlock('الوارد', Inbox, Palette.green, item.incoming_entity, item.incoming_number, item.incoming_date, item.incoming_subject)}
                  {canEdit && !archived ? <Btn label="تعديل البيانات القديمة" icon={FileText} variant="ghost" onPress={() => onAction('edit')} /> : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {tab === 'history' ? (
            hErr ? <ErrorState message="تعذر تحميل سجل التعديلات." onRetry={() => { setHErr(false); setHistory(null); }} />
              : history === null ? <ListSkeleton count={2} />
              : history.length === 0 ? <EmptyState icon={History} title="لا توجد تعديلات مسجلة" hint="أي تعديل لاحق على القضية سيُحفظ هنا ولا يُحذف." color={Palette.gold} />
              : <Card><Timeline items={timeline} /></Card>
          ) : null}

          {tab === 'files' ? (
            <Card>
              <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
                <Paperclip color={Palette.cyan} size={18} />
                <Text style={[Type.h3, { color: Colors.textPrimary }]}>مرفقات القضية</Text>
              </View>
              <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 2 }]}>كل ملف يُتحقق من سلامته بالتجزئة SHA-256 عند فتحه.</Text>
              <AttachmentsButton entityType="case" entityId={item.id} title={'مرفقات القضية ' + item.case_number} />
            </Card>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}

/* ───────────── الشاشة ───────────── */
export default function CasesScreen() {
  const { user } = useAuth();
  const session = useMemo<Session | null>(() => (user ? { userId: user.id, role: user.role } : null), [user?.id, user?.role]);
  const canManage = can(user?.role, 'cases.add'); // زر إضافة قضية
  const canEdit = can(user?.role, 'cases.edit');
  const canStatus = can(user?.role, 'cases.status');
  const canRefer = can(user?.role, 'cases.refer');
  const isAdmin = user?.role === 'admin';
  const deniedAlerted = useRef(false);
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [totals, setTotals] = useState<Record<string, number>>({}); // عدّادات القاعدة كلها (بلا بحث/تصنيف): أساس لوحة الإحصائيات
  const [counts, setCounts] = useState<Record<string, number>>({}); // عدّادات نتيجة البحث الحالي: أساس أرقام أزرار التصنيف
  const [officerNames, setOfficerNames] = useState<Record<string, string>>({});
  const [action, setAction] = useState<CaseAction | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [toast, setToast] = useState('');
  const [departments, setDepartments] = useState<DepartmentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [deptPickerVisible, setDeptPickerVisible] = useState(false);
  const [detail, setDetail] = useState<CaseItem | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sort, setSort] = useState<SortMode>('newest');

  const [caseNumber, setCaseNumber] = useState('');
  const [title, setTitle] = useState('');
  const [caseType, setCaseType] = useState('');
  const [complainant, setComplainant] = useState('');
  const [suspects, setSuspects] = useState('');
  const [incidentLocation, setIncidentLocation] = useState('');
  const [incidentDetails, setIncidentDetails] = useState('');
  const [selectedDept, setSelectedDept] = useState<DepartmentItem | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const deptMap = useMemo(() => {
    const map: Record<string, string> = {};
    departments.forEach((d) => { map[d.id] = d.name; });
    return map;
  }, [departments]);
  const deptName = useCallback((c: CaseItem) => (c.department_id ? (deptMap[c.department_id] ?? '—') : 'بدون قسم'), [deptMap]);

  const loadDepartments = useCallback(async () => {
    if (!session) return;
    try { setDepartments(await listDepartmentOptions(session)); }
    catch (error) {
      setDepartments([]);
      if (!(error instanceof ForbiddenError)) console.error('[cases] loadDepts error:', error);
    }
  }, [session]);

  // التصنيف والبحث والعدّادات كلها من قاعدة البيانات (ضمن نطاق صلاحية المستخدم)، لا تصفية شكلية في الواجهة.
  const loadCases = useCallback(async (query: string = '', status: string = 'all') => {
    if (!session) return;
    try {
      const [rows, c, t] = await Promise.all([
        listCases(session, query, false, status),
        getCaseCounts(session, query),
        query === '' ? getCaseCounts(session, '') : Promise.resolve(null),
      ]);
      setCases(rows); setCounts(c);
      if (t) setTotals(t); else if (Object.keys(totals).length === 0) setTotals(await getCaseCounts(session, ''));
      setFailed(false);
    } catch (error) {
      setCases([]);
      if (error instanceof ForbiddenError) {
        if (!deniedAlerted.current) { deniedAlerted.current = true; Alert.alert('تنبيه', 'ليست لديك صلاحية'); }
      } else {
        console.error('[cases] loadCases error:', error);
        setFailed(true);
      }
    } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => { loadDepartments(); }, [loadDepartments]);

  // يُعاد التحميل من القاعدة عند تغيّر البحث أو التصنيف (البحث بمهلة قصيرة).
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => { loadCases(searchQuery, statusFilter); }, searchQuery ? 300 : 0);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [searchQuery, statusFilter, loadCases]);

  // اسم الضابط المسؤول للقضية المفتوحة.
  useEffect(() => {
    const oid = detail?.officer_id;
    if (!session || !oid || officerNames[oid]) return;
    getUserNames(session, [oid]).then((m) => setOfficerNames((p) => ({ ...p, ...m }))).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.officer_id, session]);

  // بعد أي إجراء ناجح/فاشل: تُجلب القضية والقوائم والعدّادات من القاعدة، فتنتقل القضية للتصنيف المناسب وتتحدث الواجهة فوراً.
  const afterAction = useCallback(async (caseId: string, message: string) => {
    if (!session) return;
    try {
      const fresh = await getCase(session, caseId);
      setDetail(fresh); // null إن خرجت القضية عن النطاق
      await loadCases(searchQuery, statusFilter);
      setHistoryVersion((v) => v + 1);
      if (message) { setToast(message); setTimeout(() => setToast(''), 3500); }
    } catch (e) { console.error('[cases] refresh error:', e); }
  }, [session, loadCases, searchQuery, statusFilter]);

  const resetForm = () => {
    setCaseNumber(''); setTitle(''); setCaseType(''); setComplainant('');
    setSuspects(''); setIncidentLocation(''); setIncidentDetails(''); setSelectedDept(null);
  };

  const handleSaveCase = async () => {
    const trimmedNumber = caseNumber.trim();
    const trimmedTitle = title.trim();
    const trimmedType = caseType.trim();
    if (!trimmedNumber || !trimmedTitle || !trimmedType) {
      Alert.alert('تنبيه', 'يرجى إدخال رقم القضية وعنوانها ونوع القضية'); return;
    }
    setSaving(true);
    try {
      await insertCase(session, {
        caseNumber: trimmedNumber, title: trimmedTitle, caseType: trimmedType,
        complainant, suspects, incidentLocation, incidentDetails, departmentId: selectedDept?.id ?? null,
      });
      setModalVisible(false); resetForm(); await loadCases(searchQuery, statusFilter);
      if (searchQuery !== '' || statusFilter !== 'all') setTotals(await getCaseCounts(session, ''));
    } catch (error) {
      if (error instanceof ForbiddenError) Alert.alert('تنبيه', 'ليست لديك صلاحية');
      else if (error instanceof DuplicateCaseError) Alert.alert('خطأ', `رقم القضية "${trimmedNumber}" مستخدم مسبقاً`);
      else { console.error('[cases] save error:', error); Alert.alert('خطأ', 'فشل حفظ القضية'); }
    } finally { setSaving(false); }
  };

  const stats = useMemo(() => {
    const n = (st: string) => totals[st] ?? 0;
    const total = Object.values(totals).reduce((x, y) => x + y, 0);
    const finished = CLOSED_STATUSES.filter((st) => st !== ARCHIVED_STATUS).reduce((x, st) => x + n(st), 0); // المنتهية = مغلقة + متصالح عليها
    return { total, closed: n('مغلقة'), settled: n(SETTLED_STATUS), open: total - finished, inv: n('قيد التحقيق') };
  }, [totals]);

  const tiles: MiniStat[] = [
    { key: 't', label: 'إجمالي القضايا', value: stats.total, color: Palette.blue, icon: Layers },
    { key: 'o', label: 'القضايا المفتوحة', value: stats.open, color: Palette.cyan, icon: FolderOpen },
    { key: 'i', label: 'قيد التحقيق', value: stats.inv, color: Palette.red, icon: AlertTriangle },
    { key: 'c', label: 'القضايا المغلقة', value: stats.closed, color: Palette.green, icon: FolderCheck },
    { key: 's', label: 'متصالح عليها', value: stats.settled, color: Palette.gold, icon: Users },
  ];

  // أزرار التصنيف: الكل / قيد التحقيق / المغلقة / المتصالح عليها / جديدة / محالة. أرقامها من القاعدة.
  const CHIP_ORDER = ['قيد التحقيق', 'مغلقة', SETTLED_STATUS, 'جديدة', 'محالة'];
  const chips: ChipOpt<string>[] = useMemo(() => ([
    { key: 'all', label: 'جميع القضايا', count: Object.values(counts).reduce((x, y) => x + y, 0) },
    ...CHIP_ORDER.map((st) => ({ key: st, label: st === 'مغلقة' ? 'القضايا المغلقة' : st === SETTLED_STATUS ? 'المتصالح عليها' : st, count: counts[st] ?? 0, color: statusColor(st) })),
  ]), [counts]);

  const visible = useMemo(() => {
    const rows = cases.slice(); // التصنيف طُبّق في القاعدة؛ هنا الترتيب فقط
    if (sort === 'newest') rows.sort((a, b) => b.updated_at - a.updated_at);
    else if (sort === 'oldest') rows.sort((a, b) => a.updated_at - b.updated_at);
    else rows.sort((a, b) => a.case_number.localeCompare(b.case_number, 'ar', { numeric: true }));
    return rows;
  }, [cases, sort]);

  const openDetail = useCallback((c: CaseItem) => setDetail(c), []);
  const renderItem = useCallback(({ item, index }: { item: CaseItem; index: number }) => (
    <View style={{ paddingHorizontal: 18, marginBottom: 12 }}>
      <CaseCard item={item} dept={deptName(item)} index={index} onOpen={openDetail} />
    </View>
  ), [deptName, openDetail]);

  const hasQuery = searchQuery.length > 0 || statusFilter !== 'all';
  const header = (
    <View>
      <StatStrip items={tiles} />
      <SectionTitle title="سجل القضايا" hint={visible.length + ' قضية' + (statusFilter !== 'all' ? ' ضمن «' + statusFilter + '»' : '')} top={20}
        action={
          <Pressable onPress={() => setSort(NEXT_SORT[sort])} accessibilityRole="button" accessibilityLabel="تغيير الترتيب"
            style={{ flexDirection: ROW, alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 999, backgroundColor: Palette.surface, borderWidth: 1, borderColor: Palette.glassBorder }}>
            <ArrowUpDown color={Palette.cyan} size={14} />
            <Text style={[Type.caption, { color: Colors.textSecondary }]}>{SORT_LABEL[sort]}</Text>
          </Pressable>
        } />
    </View>
  );

  return (
    <Screen>
      <PageHeader title="القضايا" subtitle="إدارة ومتابعة ملفات القضايا" icon={FolderOpen} color={Palette.blue}
        actions={canManage ? <IconBtn icon={FolderPlus} label="إضافة قضية جديدة" solid color={Palette.blue} onPress={() => setModalVisible(true)} /> : undefined} />
      <SearchField value={searchQuery} onChangeText={setSearchQuery} placeholder="ابحث برقم القضية أو العنوان..." />
      <View style={{ height: 10 }} />
      <FilterChips options={chips} value={statusFilter} onChange={setStatusFilter} />
      <View style={{ height: 14 }} />

      {loading ? <ListSkeleton /> : failed ? (
        <View style={{ paddingHorizontal: 18 }}><ErrorState message="حدث خطأ أثناء تحميل القضايا." onRetry={() => { setLoading(true); void loadCases(searchQuery, statusFilter); }} /></View>
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(c) => c.id}
          renderItem={renderItem}
          ListHeaderComponent={header}
          contentContainerStyle={{ paddingBottom: 40, flexGrow: 1 }}
          showsVerticalScrollIndicator={false}
          initialNumToRender={6}
          windowSize={7}
          removeClippedSubviews
          ListEmptyComponent={
            <EmptyState
              icon={FolderOpen}
              title={hasQuery ? 'لا توجد نتائج مطابقة' : 'لا توجد قضايا مسجلة حالياً'}
              hint={hasQuery ? 'جرّب تغيير كلمات البحث أو الفلتر.' : 'لا توجد بيانات متاحة حالياً.'}
              actionLabel={!hasQuery && canManage ? 'إضافة قضية' : undefined}
              onAction={!hasQuery && canManage ? () => setModalVisible(true) : undefined}
            />
          }
        />
      )}

      <CaseDetails item={detail} dept={detail ? deptName(detail) : ''} session={session}
        officerName={detail?.officer_id ? (officerNames[detail.officer_id] ?? '…') : 'غير مسند'}
        canEdit={canEdit} canStatus={canStatus} canRefer={canRefer} historyVersion={historyVersion}
        onAction={setAction} onClose={() => { setDetail(null); setAction(null); }} />
      <EditCaseSheet item={detail} session={session} visible={action === 'edit'} onClose={() => setAction(null)} onDone={afterAction} departments={departments} isAdmin={isAdmin} />
      <StatusSheet item={detail} session={session} visible={action === 'status'} onClose={() => setAction(null)} onDone={afterAction} />
      <SettlementSheet item={detail} session={session} visible={action === 'settlement'} onClose={() => setAction(null)} onDone={afterAction} />
      <ReferSheet item={detail} session={session} visible={action === 'refer'} onClose={() => setAction(null)} onDone={afterAction} />
      {toast ? (
        <View pointerEvents="none" style={{ position: 'absolute', bottom: 24, left: 18, right: 18, alignItems: 'center' }}>
          <View style={{ backgroundColor: Palette.surfaceHi, borderColor: Palette.green, borderWidth: 1, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 10 }}>
            <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'center' }]}>{toast}</Text>
          </View>
        </View>
      ) : null}

      <Sheet visible={modalVisible} onClose={() => { setModalVisible(false); resetForm(); }} title="تسجيل قضية جديدة" subtitle="الحقول المعلّمة بنجمة إلزامية"
        footer={<>
          <Btn label="حفظ القضية" icon={Check} onPress={handleSaveCase} loading={saving} style={{ flex: 1 }} />
          <Btn label="إلغاء" variant="ghost" onPress={() => { setModalVisible(false); resetForm(); }} disabled={saving} />
        </>}>
        <Field label="رقم القضية *" value={caseNumber} onChangeText={setCaseNumber} editable={!saving} placeholder="مثال: 2025/001" />
        <Field label="عنوان القضية *" value={title} onChangeText={setTitle} editable={!saving} placeholder="عنوان موجز للقضية" />
        <Field label="نوع القضية *" value={caseType} onChangeText={setCaseType} editable={!saving} placeholder="مثال: سرقة، اعتداء" />
        <SelectField label="القسم" value={selectedDept?.name} placeholder="اختر القسم (اختياري)" onPress={() => setDeptPickerVisible(true)} disabled={saving} />
        <Field label="المُبلغ / المجني عليه" value={complainant} onChangeText={setComplainant} editable={!saving} />
        <Field label="المشتبه بهم" value={suspects} onChangeText={setSuspects} editable={!saving} />
        <Field label="موقع الحادث" value={incidentLocation} onChangeText={setIncidentLocation} editable={!saving} />
        <Field label="تفاصيل الواقعة" value={incidentDetails} onChangeText={setIncidentDetails} editable={!saving} multiline />
      </Sheet>

      <Sheet visible={deptPickerVisible} onClose={() => setDeptPickerVisible(false)} title="اختر القسم">
        <View style={{ gap: 8 }}>
          {[{ id: '', name: 'بدون قسم' }, ...departments].map((d) => {
            const on = d.id === '' ? !selectedDept : selectedDept?.id === d.id;
            return (
              <Card key={d.id || 'none'} accent={on ? Palette.cyan : undefined}
                onPress={() => { setSelectedDept(d.id === '' ? null : d); setDeptPickerVisible(false); }} label={d.name}>
                <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={[Type.bodyLg, { color: Colors.textPrimary }]}>{d.name}</Text>
                  {on ? <Check color={Palette.cyan} size={18} /> : null}
                </View>
              </Card>
            );
          })}
        </View>
      </Sheet>
    </Screen>
  );
}
