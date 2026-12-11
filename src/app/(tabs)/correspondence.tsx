// SECURECASEDESK_CORRESPONDENCE_V1 — شاشة الصادر والوارد: تسجيل ومتابعة المعاملات حسب الجهة التي يحددها المستخدم.
// المنطق والصلاحيات في modules/correspondence وservices/correspondence.service؛ هنا العرض فقط.
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { View, Text, FlatList, Alert, Pressable } from 'react-native';
import {
  ArrowUpRight, Inbox, Plus, Building2, CalendarDays, Layers, Link2, Clock, AlertTriangle, Check, Pencil, Ban, Reply, Hash, Repeat,
} from 'lucide-react-native';
import { Colors, Palette, Type } from '@/constants/theme';
import { ROW } from '@/constants/rtl';
import { useAuth } from '@/context/AuthContext';
import { can } from '@/security/permissions';
import { ForbiddenError, type Session } from '@/security/guard';
import {
  listCorrespondence, getCorrespondenceStats, createCorrespondence, updateCorrespondence, changeCorrespondenceStatus,
  suggestNextNumber, listCorrespondenceEntities, CorrespondenceError, CORRESPONDENCE_STATUSES, CORRESPONDENCE_PRIORITIES, CANCELLED_STATUS,
  type CorrespondenceItem, type CorrespondenceStats, type CorrespondenceDirection,
} from '@/services/correspondence.service';
import { listCaseOptions } from '@/services/cases.service';
import { isoDate } from '@/modules/cases/cases-actions';
import {
  Screen, PageHeader, IconBtn, Card, Pill, MetaItem, StatStrip, SearchField, FilterChips, Btn, Field, SelectField,
  Sheet, ListSkeleton, SectionTitle, type MiniStat, type ChipOpt,
} from '@/components/ui/Kit';
import { EmptyState, ErrorState } from '@/components/ui/States';
import { FadeIn } from '@/components/ui/Motion';

type DirFilter = 'all' | CorrespondenceDirection;
type StatusFilter = 'all' | 'open' | (typeof CORRESPONDENCE_STATUSES)[number];
interface CaseOption { id: string; case_number: string; title: string }

const DIR_COLOR: Record<CorrespondenceDirection, string> = { out: Palette.blue, in: Palette.green };
const DIR_LABEL: Record<CorrespondenceDirection, string> = { out: 'صادر', in: 'وارد' };
const statusColor = (s: string) => s === 'مسجلة' ? Palette.blue : s === 'قيد المتابعة' ? Palette.gold : s === 'تم الرد' ? Palette.green : s === CANCELLED_STATUS ? Palette.red : Colors.textMuted;
const priorityColor = (p: string) => p === 'عاجل جداً' ? Palette.red : p === 'عاجل' ? Palette.gold : Colors.textMuted;
const fmtDay = (ms: number | null | undefined) => { const d = isoDate(ms); return d ? d.split('-').join('/') : '—'; };
const todayIso = () => isoDate(Date.now()) ?? '';

function messageOf(e: unknown): string {
  if (e instanceof ForbiddenError) return 'ليست لديك صلاحية لهذا الإجراء';
  if (e instanceof CorrespondenceError) {
    if (e.code === 'NOT_FOUND') return 'المعاملة غير موجودة';
    if (e.code === 'CANCELLED') return 'المعاملة ملغاة ولا يمكن تعديلها';
    if (e.code === 'NO_CHANGES') return 'لا توجد تغييرات لحفظها';
    if (e.code === 'REASON_REQUIRED') return 'سبب الإلغاء مطلوب';
    if (e.code === 'CASE_FORBIDDEN') return 'القضية المختارة غير متاحة لك';
    return e.message;
  }
  return 'حدث خطأ غير متوقع';
}

const CorrCard = React.memo(function CorrCard({ item, onOpen }: { item: CorrespondenceItem; onOpen: (c: CorrespondenceItem) => void }) {
  const c = DIR_COLOR[item.direction];
  const Icon = item.direction === 'out' ? ArrowUpRight : Inbox;
  const cancelled = item.status === CANCELLED_STATUS;
  return (
    <FadeIn>
      <Card accent={c} onPress={() => onOpen(item)} label={DIR_LABEL[item.direction] + ' ' + item.ref_number}>
        <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Icon color={c} size={18} />
          <Text style={[Type.h3, { color: Colors.textPrimary, flex: 1, textAlign: 'right' }]} numberOfLines={1}>{DIR_LABEL[item.direction]} رقم {item.ref_number}</Text>
          <Pill label={item.status} color={statusColor(item.status)} />
        </View>
        <Text style={[Type.body, { color: cancelled ? Colors.textMuted : Colors.textPrimary, textAlign: 'right', textDecorationLine: cancelled ? 'line-through' : 'none' }]} numberOfLines={2}>{item.subject}</Text>
        <View style={{ flexDirection: ROW, flexWrap: 'wrap', gap: 14, marginTop: 10 }}>
          <MetaItem icon={Building2} label={item.direction === 'out' ? 'إلى' : 'من'} value={item.entity} color={c} />
          <MetaItem icon={CalendarDays} label="التاريخ" value={fmtDay(item.doc_date)} color={c} />
          {item.case_number ? <MetaItem icon={Link2} label="القضية" value={item.case_number} color={Palette.cyan} /> : null}
          {item.priority !== 'عادي' ? <MetaItem icon={AlertTriangle} label="الأولوية" value={item.priority} color={priorityColor(item.priority)} /> : null}
        </View>
      </Card>
    </FadeIn>
  );
});

export default function CorrespondenceScreen() {
  const { user } = useAuth();
  const session = useMemo<Session | null>(() => (user ? { userId: user.id, role: user.role } : null), [user?.id, user?.role]);
  const canManage = can(user?.role, 'correspondence.manage');
  const [items, setItems] = useState<CorrespondenceItem[]>([]);
  const [stats, setStats] = useState<CorrespondenceStats | null>(null);
  const [entities, setEntities] = useState<string[]>([]);
  const [cases, setCases] = useState<CaseOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [dir, setDir] = useState<DirFilter>('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [entityFilter, setEntityFilter] = useState<string>('');
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<CorrespondenceItem | null>(null);
  const [toast, setToast] = useState('');
  // نموذج التسجيل/التعديل
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CorrespondenceItem | null>(null);
  const [fDir, setFDir] = useState<CorrespondenceDirection>('out');
  const [fNumber, setFNumber] = useState(''); const [fEntity, setFEntity] = useState(''); const [fSubject, setFSubject] = useState('');
  const [fDate, setFDate] = useState(todayIso()); const [fSummary, setFSummary] = useState(''); const [fPriority, setFPriority] = useState('عادي');
  const [fCase, setFCase] = useState<CaseOption | null>(null); const [fReplyTo, setFReplyTo] = useState<CorrespondenceItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [entityPicker, setEntityPicker] = useState(false); const [casePicker, setCasePicker] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false); const [cancelReason, setCancelReason] = useState('');
  const reqId = useRef(0);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500); };

  const load = useCallback(async () => {
    if (!session) return;
    const my = ++reqId.current;
    try {
      const [rows, st] = await Promise.all([
        listCorrespondence(session, { direction: dir, status, entity: entityFilter || undefined, query }),
        getCorrespondenceStats(session),
      ]);
      if (my !== reqId.current) return; // طلب أحدث بدأ بعد هذا
      setItems(rows); setStats(st); setFailed(false);
    } catch (e) {
      if (my !== reqId.current) return;
      if (!(e instanceof ForbiddenError)) console.error('[correspondence] load error:', e);
      setFailed(true);
    } finally { if (my === reqId.current) setLoading(false); }
  }, [session, dir, status, entityFilter, query]);

  useEffect(() => { const t = setTimeout(() => { void load(); }, query ? 250 : 0); return () => clearTimeout(t); }, [load, query]);
  useEffect(() => { if (session) listCorrespondenceEntities(session).then(setEntities).catch(() => undefined); }, [session, items.length]);

  const openForm = async (kind: CorrespondenceDirection, item: CorrespondenceItem | null = null, replyTo: CorrespondenceItem | null = null) => {
    setEditing(item); setFDir(item ? item.direction : kind); setFReplyTo(replyTo);
    setFNumber(item?.ref_number ?? ''); setFEntity(item?.entity ?? replyTo?.entity ?? ''); setFSubject(item?.subject ?? (replyTo ? 'رداً على: ' + replyTo.subject : ''));
    setFDate(item ? (isoDate(item.doc_date) ?? todayIso()) : todayIso()); setFSummary(item?.summary ?? ''); setFPriority(item?.priority ?? 'عادي');
    setFCase(item?.linked_case_id ? { id: item.linked_case_id, case_number: item.case_number ?? '', title: item.case_title ?? '' } : null);
    setFormOpen(true);
    if (!item && session) { try { setFNumber(await suggestNextNumber(session, kind)); } catch { /* الاقتراح اختياري */ } }
  };
  const loadCaseOptions = async () => { if (!session || !can(user?.role, 'cases.view')) return; try { setCases(await listCaseOptions(session)); } catch { /* اختياري */ } };

  const save = async () => {
    if (!fNumber.trim() || !fEntity.trim() || !fSubject.trim()) { Alert.alert('تنبيه', 'أدخل الرقم والجهة والموضوع'); return; }
    setSaving(true);
    try {
      if (editing) {
        await updateCorrespondence(session, editing.id, { refNumber: fNumber, entity: fEntity, subject: fSubject, date: fDate, summary: fSummary, priority: fPriority, linkedCaseId: fCase?.id ?? null });
      } else {
        await createCorrespondence(session, { direction: fDir, refNumber: fNumber, entity: fEntity, subject: fSubject, date: fDate, summary: fSummary, priority: fPriority, linkedCaseId: fCase?.id ?? null, replyToId: fReplyTo?.id ?? null });
      }
      setFormOpen(false); setDetail(null); flash(editing ? 'تم حفظ التعديل' : 'تم تسجيل المعاملة'); await load();
    } catch (e) { Alert.alert('تنبيه', messageOf(e)); } finally { setSaving(false); }
  };

  const setSt = async (it: CorrespondenceItem, st: string, reason?: string) => {
    try { await changeCorrespondenceStatus(session, it.id, st, reason); setDetail(null); setCancelOpen(false); setCancelReason(''); flash('تم تحديث الحالة'); await load(); }
    catch (e) { Alert.alert('تنبيه', messageOf(e)); }
  };

  const tiles: MiniStat[] = [
    { key: 't', label: 'إجمالي المعاملات', value: stats?.total ?? 0, color: Palette.blue, icon: Layers },
    { key: 'o', label: 'صادر', value: stats?.out ?? 0, color: Palette.blue, icon: ArrowUpRight },
    { key: 'i', label: 'وارد', value: stats?.in ?? 0, color: Palette.green, icon: Inbox },
    { key: 'p', label: 'قيد المتابعة', value: stats?.open ?? 0, color: Palette.gold, icon: Clock },
    { key: 'u', label: 'عاجلة مفتوحة', value: stats?.urgentOpen ?? 0, color: Palette.red, icon: AlertTriangle },
  ];
  const dirChips: ChipOpt<DirFilter>[] = [
    { key: 'all', label: 'الكل', count: stats?.total }, { key: 'out', label: 'الصادر', count: stats?.out, color: Palette.blue }, { key: 'in', label: 'الوارد', count: stats?.in, color: Palette.green },
  ];
  const statusChips: ChipOpt<StatusFilter>[] = [
    { key: 'all', label: 'كل الحالات' }, { key: 'open', label: 'مفتوحة', color: Palette.gold },
    ...CORRESPONDENCE_STATUSES.map((s) => ({ key: s as StatusFilter, label: s, color: statusColor(s) })),
  ];

  const renderItem = useCallback(({ item }: { item: CorrespondenceItem }) => (
    <View style={{ paddingHorizontal: 18, marginBottom: 12 }}><CorrCard item={item} onOpen={setDetail} /></View>
  ), []);

  const header = (
    <View>
      <StatStrip items={tiles} />
      {stats && stats.byEntity.length > 0 ? (
        <View>
          <SectionTitle title="حسب الجهة" hint={entityFilter ? 'مصفّى: ' + entityFilter : 'اضغط جهة للتصفية'} top={16} />
          <FilterChips options={[{ key: '', label: 'كل الجهات' }, ...stats.byEntity.map((e) => ({ key: e.entity, label: e.entity, count: e.total }))]} value={entityFilter} onChange={setEntityFilter} />
        </View>
      ) : null}
      <SectionTitle title="سجل المعاملات" hint={items.length + ' معاملة'} top={18} />
    </View>
  );
  const hasQuery = query.length > 0 || dir !== 'all' || status !== 'all' || !!entityFilter;

  return (
    <Screen>
      <PageHeader title="الصادر والوارد" subtitle="تسجيل ومتابعة المراسلات حسب الجهة" icon={Repeat} color={Palette.blue}
        actions={canManage ? <IconBtn icon={Plus} label="تسجيل معاملة جديدة" solid color={Palette.blue} onPress={() => { void openForm(dir === 'in' ? 'in' : 'out'); }} /> : undefined} />
      <SearchField value={query} onChangeText={setQuery} placeholder="ابحث بالرقم أو الجهة أو الموضوع..." />
      <View style={{ height: 10 }} />
      <FilterChips options={dirChips} value={dir} onChange={setDir} />
      <View style={{ height: 8 }} />
      <FilterChips options={statusChips} value={status} onChange={setStatus} />
      <View style={{ height: 12 }} />
      {toast ? <Text style={[Type.caption, { color: Palette.green, textAlign: 'center', marginBottom: 6 }]}>{toast}</Text> : null}

      {loading ? <ListSkeleton /> : failed ? (
        <View style={{ paddingHorizontal: 18 }}><ErrorState message="تعذر تحميل المراسلات." onRetry={() => { setLoading(true); void load(); }} /></View>
      ) : (
        <FlatList data={items} keyExtractor={(c) => c.id} renderItem={renderItem} ListHeaderComponent={header}
          contentContainerStyle={{ paddingBottom: 40, flexGrow: 1 }} showsVerticalScrollIndicator={false} initialNumToRender={6} windowSize={7}
          ListEmptyComponent={<EmptyState icon={Repeat} title={hasQuery ? 'لا توجد نتائج مطابقة' : 'لا توجد معاملات مسجلة'} hint={hasQuery ? 'جرّب تغيير البحث أو الفلاتر.' : 'سجّل أول صادر أو وارد وحدّد الجهة بنفسك.'}
            actionLabel={!hasQuery && canManage ? 'تسجيل معاملة' : undefined} onAction={!hasQuery && canManage ? () => { void openForm('out'); } : undefined} />} />
      )}

      {/* التفاصيل */}
      <Sheet visible={!!detail} onClose={() => setDetail(null)} title={detail ? DIR_LABEL[detail.direction] + ' رقم ' + detail.ref_number : ''} subtitle={detail?.entity}
        footer={detail && canManage && detail.status !== CANCELLED_STATUS ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: ROW, gap: 8 }}>
              <Btn label="تعديل" icon={Pencil} variant="ghost" style={{ flex: 1 }} onPress={() => { const d = detail; setDetail(null); void openForm(d.direction, d); }} />
              {detail.direction === 'in' ? <Btn label="تسجيل رد" icon={Reply} style={{ flex: 1 }} onPress={() => { const d = detail; setDetail(null); void openForm('out', null, d); }} /> : null}
            </View>
            <View style={{ flexDirection: ROW, gap: 8 }}>
              {detail.status !== 'قيد المتابعة' ? <Btn label="قيد المتابعة" icon={Clock} variant="ghost" style={{ flex: 1 }} onPress={() => { void setSt(detail, 'قيد المتابعة'); }} /> : null}
              {detail.status !== 'مغلقة' ? <Btn label="إغلاق" icon={Check} variant="ghost" style={{ flex: 1 }} onPress={() => { void setSt(detail, 'مغلقة'); }} /> : null}
              <Btn label="إلغاء" icon={Ban} variant="danger" style={{ flex: 1 }} onPress={() => setCancelOpen(true)} />
            </View>
          </View>
        ) : undefined}>
        {detail ? (
          <View style={{ gap: 12 }}>
            <Card accent={DIR_COLOR[detail.direction]}>
              <View style={{ flexDirection: ROW, flexWrap: 'wrap', gap: 14 }}>
                <MetaItem icon={Hash} label="الرقم" value={detail.ref_number} color={DIR_COLOR[detail.direction]} />
                <MetaItem icon={Building2} label={detail.direction === 'out' ? 'الجهة المرسل إليها' : 'الجهة المرسِلة'} value={detail.entity} color={DIR_COLOR[detail.direction]} />
                <MetaItem icon={CalendarDays} label="التاريخ" value={fmtDay(detail.doc_date)} color={DIR_COLOR[detail.direction]} />
                <MetaItem icon={Clock} label="الحالة" value={detail.status} color={statusColor(detail.status)} />
                <MetaItem icon={AlertTriangle} label="الأولوية" value={detail.priority} color={priorityColor(detail.priority)} />
                {detail.case_number ? <MetaItem icon={Link2} label="القضية المرتبطة" value={detail.case_number + (detail.case_title ? ' - ' + detail.case_title : '')} color={Palette.cyan} /> : null}
                {detail.reply_to_number ? <MetaItem icon={Reply} label="رد على وارد رقم" value={detail.reply_to_number} color={Palette.green} /> : null}
              </View>
              <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>الموضوع</Text>
              <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{detail.subject}</Text>
              {detail.summary ? (<><Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 12 }]}>الملخص / الملاحظات</Text>
                <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>{detail.summary}</Text></>) : null}
              {detail.cancel_reason ? <Text style={[Type.caption, { color: Palette.red, textAlign: 'right', marginTop: 12 }]}>سبب الإلغاء: {detail.cancel_reason}</Text> : null}
            </Card>
          </View>
        ) : null}
      </Sheet>

      {/* سبب الإلغاء */}
      <Sheet visible={cancelOpen} onClose={() => setCancelOpen(false)} title="إلغاء المعاملة" subtitle="الإلغاء نهائي ويبقى السجل محفوظاً في التدقيق"
        footer={<Btn label="تأكيد الإلغاء" variant="danger" icon={Ban} onPress={() => { if (detail) void setSt(detail, CANCELLED_STATUS, cancelReason); }} />}>
        <Field label="سبب الإلغاء *" value={cancelReason} onChangeText={setCancelReason} multiline placeholder="اكتب السبب" />
      </Sheet>

      {/* النموذج */}
      <Sheet visible={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'تعديل معاملة' : 'تسجيل ' + DIR_LABEL[fDir] + ' جديد'} subtitle="الحقول المعلّمة بنجمة إلزامية"
        footer={<Btn label={editing ? 'حفظ التعديل' : 'تسجيل'} icon={Check} loading={saving} disabled={saving} onPress={() => { void save(); }} />}>
        {!editing ? (
          <View style={{ marginBottom: 14 }}>
            <FilterChips options={[{ key: 'out', label: 'صادر', color: Palette.blue }, { key: 'in', label: 'وارد', color: Palette.green }]} value={fDir}
              onChange={(k) => { setFDir(k); if (!fReplyTo) void (async () => { try { setFNumber(await suggestNextNumber(session, k, fDate)); } catch { /* اختياري */ } })(); }} />
          </View>
        ) : null}
        {fReplyTo ? <Text style={[Type.caption, { color: Palette.green, textAlign: 'right', marginBottom: 10 }]}>رد على الوارد رقم {fReplyTo.ref_number} من {fReplyTo.entity}</Text> : null}
        <Field label={'رقم ' + DIR_LABEL[fDir] + ' *'} value={fNumber} onChangeText={setFNumber} placeholder="مثال: 125" editable={!saving} />
        <SelectField label={(fDir === 'out' ? 'الجهة المرسل إليها' : 'الجهة المرسِلة') + ' *'} value={fEntity} placeholder="اختر جهة أو اكتب جهة جديدة" onPress={() => setEntityPicker(true)} disabled={saving} />
        <Field label="التاريخ * (YYYY-MM-DD)" value={fDate} onChangeText={setFDate} placeholder="2026-12-11" editable={!saving} />
        <Field label="الموضوع *" value={fSubject} onChangeText={setFSubject} multiline editable={!saving} />
        <Field label="الملخص / ملاحظات" value={fSummary} onChangeText={setFSummary} multiline editable={!saving} />
        <Text style={[Type.caption, { color: Colors.textSecondary, textAlign: 'right', marginBottom: 6 }]}>الأولوية</Text>
        <View style={{ marginBottom: 14 }}>
          <FilterChips options={CORRESPONDENCE_PRIORITIES.map((p) => ({ key: p, label: p, color: p === 'عادي' ? Palette.cyan : priorityColor(p) }))} value={fPriority as (typeof CORRESPONDENCE_PRIORITIES)[number]} onChange={setFPriority} />
        </View>
        {can(user?.role, 'cases.view') ? (
          <SelectField label="ربط بقضية (اختياري)" value={fCase ? fCase.case_number + (fCase.title ? ' - ' + fCase.title : '') : null} placeholder="بدون ربط"
            onPress={() => { void loadCaseOptions(); setCasePicker(true); }} disabled={saving} />
        ) : null}
      </Sheet>

      {/* اختيار الجهة: من المقترحات أو كتابة جديدة */}
      <Sheet visible={entityPicker} onClose={() => setEntityPicker(false)} title="اختر الجهة" subtitle="اكتب أي جهة جديدة وستُحفظ للاقتراح لاحقاً">
        <Field label="الجهة" value={fEntity} onChangeText={setFEntity} placeholder="اكتب اسم الجهة" />
        <Btn label="اعتماد" icon={Check} onPress={() => setEntityPicker(false)} />
        <View style={{ height: 12 }} />
        {entities.filter((n) => !fEntity.trim() || n.toLowerCase().includes(fEntity.trim().toLowerCase())).slice(0, 40).map((n) => (
          <Pressable key={n} onPress={() => { setFEntity(n); setEntityPicker(false); }} accessibilityRole="button"
            style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Palette.glassBorder }}>
            <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{n}</Text>
          </Pressable>
        ))}
      </Sheet>

      <Sheet visible={casePicker} onClose={() => setCasePicker(false)} title="اختر القضية">
        <Pressable onPress={() => { setFCase(null); setCasePicker(false); }} accessibilityRole="button" style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Palette.glassBorder }}>
          <Text style={[Type.bodyLg, { color: Colors.textMuted, textAlign: 'right' }]}>بدون ربط</Text>
        </Pressable>
        {cases.map((c) => (
          <Pressable key={c.id} onPress={() => { setFCase(c); setCasePicker(false); }} accessibilityRole="button" style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: Palette.glassBorder }}>
            <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{c.case_number} - {c.title}</Text>
          </Pressable>
        ))}
      </Sheet>
    </Screen>
  );
}
