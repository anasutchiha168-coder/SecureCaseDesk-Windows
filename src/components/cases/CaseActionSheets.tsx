// SECURECASEDESK_CASES_V2 — نوافذ إجراءات القضية: تعديل البيانات، تغيير الحالة (مع الصلح)، تعديل الصلح، إحالة القضية إلى ضابط آخر.
// كل إجراء يمر عبر خدمات حقيقية (صلاحية + نطاق + معاملة + سجل). الواجهة لا تكتب في القاعدة مباشرة.
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Alert, ScrollView, Pressable } from 'react-native';
import { Check, UserCog, ArrowRightLeft, Pencil } from 'lucide-react-native';
import { Colors, Palette, Type, tint } from '@/constants/theme';
import { ROW } from '@/constants/rtl';
import { ForbiddenError, type Session } from '@/security/guard';
import { roleLabel } from '@/security/permissions';
import type { CaseItem } from '@/services/cases.service';
import {
  CaseActionError, CASE_STATUSES, SETTLED_STATUS, isoDate, updateCase, changeCaseStatus, updateCaseSettlement,
  referCase, listReferralOfficers, listCaseEntities, transferCase, type CasePatch, type ReferralOfficer,
} from '@/services/cases-actions.service';
import { Sheet, Btn, Field, SelectField, Card, Pill, SectionTitle } from '@/components/ui/Kit';

export function statusColor(status: string): string {
  if (status === 'قيد التحقيق') return Palette.red;
  if (status === 'محالة') return Palette.purple;
  if (status === 'مغلقة') return Palette.green;
  if (status === SETTLED_STATUS) return Palette.gold;
  if (status === 'مؤرشفة') return Colors.textMuted;
  return Palette.blue; // جديدة
}

// رسالة عربية واضحة بدل الفشل العام.
export function explainError(e: unknown): string {
  if (e instanceof ForbiddenError) return 'ليست لديك صلاحية لتنفيذ هذا الإجراء';
  if (e instanceof CaseActionError) {
    switch (e.code) {
      case 'NO_CHANGES': return 'لا توجد تغييرات للحفظ';
      case 'NOT_FOUND': return 'القضية غير موجودة أو خارج نطاق صلاحيتك';
      case 'ARCHIVED': return 'القضية مؤرشفة ولا يمكن تعديلها';
      case 'REASON_REQUIRED': return 'السبب مطلوب لهذا الإجراء';
      case 'DUPLICATE_NUMBER': return 'رقم القضية مستخدم مسبقاً';
      case 'NOT_SETTLED': return 'القضية ليست في حالة «متصالح عليها»';
      case 'DEPARTMENT_INVALID': return 'القسم غير صالح';
      default: return e.message && e.message !== e.code ? e.message : 'تعذر تنفيذ الإجراء';
    }
  }
  console.error('[cases] action error:', e);
  return 'حدث خطأ غير متوقع، لم يتم حفظ أي تغيير';
}

const todayIso = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const norm = (v: string | null | undefined) => (v ?? '').trim();

interface BaseProps { item: CaseItem | null; session: Session | null; visible: boolean; onClose: () => void; onDone: (caseId: string, message: string) => void }

/* ───────────── حقل جهة: اختيار من الجهات المحفوظة أو كتابة جهة جديدة يدوياً ───────────── */
function EntityField({ label, value, onChange, entities, disabled }: { label: string; value: string; onChange: (v: string) => void; entities: string[]; disabled?: boolean }) {
  const q = value.trim().toLowerCase();
  const sugg = useMemo(() => entities.filter((e) => e.toLowerCase() !== q && (!q || e.toLowerCase().includes(q))).slice(0, 12), [entities, q]);
  return (
    <View>
      <Field label={label} value={value} onChangeText={onChange} editable={!disabled} placeholder="اختر من الجهات أو اكتب اسم جهة جديدة" />
      {sugg.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginTop: -8, marginBottom: 12 }} contentContainerStyle={{ gap: 8 }}>
          {sugg.map((e) => (
            <Pressable key={e} onPress={() => onChange(e)} disabled={disabled} accessibilityRole="button" accessibilityLabel={'اختيار الجهة ' + e}
              style={{ paddingHorizontal: 12, height: 32, borderRadius: 999, justifyContent: 'center', backgroundColor: tint(Palette.cyan, 0.12), borderWidth: 1, borderColor: tint(Palette.cyan, 0.4) }}>
              <Text style={[Type.caption, { color: Palette.cyan }]}>{e}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

/* ───────────── تعديل بيانات القضية ───────────── */
export function EditCaseSheet({ item, session, visible, onClose, onDone, departments, isAdmin }: BaseProps & { departments: { id: string; name: string }[]; isAdmin: boolean }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [deptId, setDeptId] = useState<string | null>(null);
  const [deptPicker, setDeptPicker] = useState(false);
  const [entities, setEntities] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const id = item?.id;

  useEffect(() => {
    if (!item || !visible) return;
    setF({
      case_number: item.case_number, title: item.title, case_type: item.case_type, complainant: item.complainant ?? '', suspects: item.suspects ?? '',
      incident_location: item.incident_location ?? '', incident_details: item.incident_details ?? '',
      outgoing_entity: item.outgoing_entity ?? '', outgoing_number: item.outgoing_number ?? '', outgoing_date: isoDate(item.outgoing_date) ?? '', outgoing_subject: item.outgoing_subject ?? '',
      incoming_entity: item.incoming_entity ?? '', incoming_number: item.incoming_number ?? '', incoming_date: isoDate(item.incoming_date) ?? '', incoming_subject: item.incoming_subject ?? '',
    });
    setReason(''); setDeptId(item.department_id);
    listCaseEntities(session).then(setEntities).catch(() => setEntities([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, visible]);

  const set = (k: string) => (v: string) => setF((p) => ({ ...p, [k]: v }));

  const save = async () => {
    if (!item) return;
    const current: Record<string, string> = {
      case_number: item.case_number, title: item.title, case_type: item.case_type, complainant: item.complainant ?? '', suspects: item.suspects ?? '',
      incident_location: item.incident_location ?? '', incident_details: item.incident_details ?? '',
      outgoing_entity: item.outgoing_entity ?? '', outgoing_number: item.outgoing_number ?? '', outgoing_date: isoDate(item.outgoing_date) ?? '', outgoing_subject: item.outgoing_subject ?? '',
      incoming_entity: item.incoming_entity ?? '', incoming_number: item.incoming_number ?? '', incoming_date: isoDate(item.incoming_date) ?? '', incoming_subject: item.incoming_subject ?? '',
    };
    const patch: CasePatch = {};
    for (const k of Object.keys(current)) {
      if (k === 'case_number' && !isAdmin) continue;
      if (norm(f[k]) !== norm(current[k])) (patch as Record<string, string>)[k] = f[k] ?? '';
    }
    const deptChanged = isAdmin && deptId && deptId !== item.department_id;
    if (Object.keys(patch).length === 0 && !deptChanged) { Alert.alert('تنبيه', 'لا توجد تغييرات للحفظ'); return; }
    if (!norm(f.title) || !norm(f.case_type) || !norm(f.case_number)) { Alert.alert('تنبيه', 'رقم القضية وعنوانها ونوعها مطلوبة'); return; }
    if (deptChanged && !norm(reason)) { Alert.alert('تنبيه', 'سبب نقل القضية بين الأقسام مطلوب'); return; }
    setSaving(true);
    try {
      if (Object.keys(patch).length > 0) await updateCase(session, item.id, patch, reason);
      if (deptChanged && deptId) await transferCase(session, item.id, deptId, reason);
      onDone(item.id, 'تم حفظ التعديلات'); onClose();
    } catch (e) { Alert.alert('تعذر الحفظ', explainError(e)); onDone(item.id, ''); }
    finally { setSaving(false); }
  };

  const deptName = departments.find((d) => d.id === deptId)?.name;
  return (
    <>
      <Sheet visible={visible} onClose={onClose} title="تعديل بيانات القضية" subtitle={item ? 'قضية ' + item.case_number : ''}
        footer={<>
          <Btn label="حفظ التعديلات" icon={Check} onPress={save} loading={saving} style={{ flex: 1 }} />
          <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
        </>}>
        {isAdmin
          ? <Field label="رقم القضية *" value={f.case_number ?? ''} onChangeText={set('case_number')} editable={!saving} />
          : <Field label="رقم القضية (يغيّره المدير فقط)" value={f.case_number ?? ''} editable={false} />}
        <Field label="عنوان القضية *" value={f.title ?? ''} onChangeText={set('title')} editable={!saving} />
        <Field label="نوع القضية *" value={f.case_type ?? ''} onChangeText={set('case_type')} editable={!saving} />
        <Field label="المُبلغ / المجني عليه" value={f.complainant ?? ''} onChangeText={set('complainant')} editable={!saving} />
        <Field label="المشتبه بهم" value={f.suspects ?? ''} onChangeText={set('suspects')} editable={!saving} />
        <Field label="موقع الحادث" value={f.incident_location ?? ''} onChangeText={set('incident_location')} editable={!saving} />
        <Field label="تفاصيل الواقعة" value={f.incident_details ?? ''} onChangeText={set('incident_details')} editable={!saving} multiline />
        {isAdmin ? <SelectField label="القسم (نقل بين الأقسام، يتطلب سبباً)" value={deptName} placeholder="اختر القسم" onPress={() => setDeptPicker(true)} disabled={saving} /> : null}

        <SectionTitle title="الصادر" top={6} />
        <EntityField label="جهة الصادر" value={f.outgoing_entity ?? ''} onChange={set('outgoing_entity')} entities={entities} disabled={saving} />
        <Field label="رقم الصادر" value={f.outgoing_number ?? ''} onChangeText={set('outgoing_number')} editable={!saving} />
        <Field label="تاريخ الصادر (سنة-شهر-يوم)" value={f.outgoing_date ?? ''} onChangeText={set('outgoing_date')} editable={!saving} placeholder="2026-03-15" keyboardType="numbers-and-punctuation" />
        <Field label="موضوع / ملاحظات الصادر" value={f.outgoing_subject ?? ''} onChangeText={set('outgoing_subject')} editable={!saving} multiline />

        <SectionTitle title="الوارد" top={6} />
        <EntityField label="جهة الوارد" value={f.incoming_entity ?? ''} onChange={set('incoming_entity')} entities={entities} disabled={saving} />
        <Field label="رقم الوارد" value={f.incoming_number ?? ''} onChangeText={set('incoming_number')} editable={!saving} />
        <Field label="تاريخ الوارد (سنة-شهر-يوم)" value={f.incoming_date ?? ''} onChangeText={set('incoming_date')} editable={!saving} placeholder="2026-03-15" keyboardType="numbers-and-punctuation" />
        <Field label="موضوع / ملاحظات الوارد" value={f.incoming_subject ?? ''} onChangeText={set('incoming_subject')} editable={!saving} multiline />

        <Field label="سبب التعديل (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} />
      </Sheet>
      <Sheet visible={deptPicker} onClose={() => setDeptPicker(false)} title="اختر القسم">
        <View style={{ gap: 8 }}>
          {departments.map((d) => (
            <Card key={d.id} accent={d.id === deptId ? Palette.cyan : undefined} onPress={() => { setDeptId(d.id); setDeptPicker(false); }} label={d.name}>
              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={[Type.bodyLg, { color: Colors.textPrimary }]}>{d.name}</Text>
                {d.id === deptId ? <Check color={Palette.cyan} size={18} /> : null}
              </View>
            </Card>
          ))}
        </View>
      </Sheet>
    </>
  );
}

/* ───────────── تغيير الحالة (مع بيانات الصلح عند اختيار «متصالح عليها») ───────────── */
export function StatusSheet({ item, session, visible, onClose, onDone }: BaseProps) {
  const [sel, setSel] = useState<string>('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [parties, setParties] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const id = item?.id;

  useEffect(() => {
    if (!item || !visible) return;
    setSel(item.status); setReason('');
    setDate(isoDate(item.settlement_date) ?? todayIso()); setParties(item.settlement_parties ?? ''); setNotes(item.settlement_notes ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, visible]);

  const save = async () => {
    if (!item) return;
    if (sel === item.status) { Alert.alert('تنبيه', 'اختر حالة مختلفة عن الحالة الحالية'); return; }
    if (sel === SETTLED_STATUS && !norm(date)) { Alert.alert('تنبيه', 'تاريخ الصلح مطلوب'); return; }
    setSaving(true);
    try {
      await changeCaseStatus(session, item.id, sel, reason, sel === SETTLED_STATUS ? { date, parties, notes } : undefined);
      onDone(item.id, 'تم تغيير الحالة إلى «' + sel + '»'); onClose();
    } catch (e) { Alert.alert('تعذر تغيير الحالة', explainError(e)); onDone(item.id, ''); }
    finally { setSaving(false); }
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="تغيير حالة القضية" subtitle={item ? 'قضية ' + item.case_number + ' • الحالية: ' + item.status : ''}
      footer={<>
        <Btn label="حفظ الحالة" icon={ArrowRightLeft} onPress={save} loading={saving} disabled={!item || sel === item.status} style={{ flex: 1 }} />
        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
      </>}>
      <View style={{ gap: 8, marginBottom: 14 }}>
        {CASE_STATUSES.map((st) => {
          const on = sel === st; const c = statusColor(st);
          return (
            <Card key={st} accent={on ? c : undefined} onPress={() => setSel(st)} label={'اختيار الحالة ' + st}>
              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between' }}>
                <Pill label={st} color={c} />
                <Text style={[Type.caption, { color: Colors.textMuted }]}>
                  {item?.status === st ? 'الحالة الحالية' : st === 'مغلقة' ? 'انتهاء الإجراءات' : st === SETTLED_STATUS ? 'انتهت بالصلح' : ''}
                </Text>
                {on ? <Check color={c} size={18} /> : <View style={{ width: 18 }} />}
              </View>
            </Card>
          );
        })}
      </View>
      {sel === SETTLED_STATUS ? (
        <>
          <SectionTitle title="بيانات الصلح" top={0} />
          <Field label="تاريخ الصلح * (سنة-شهر-يوم)" value={date} onChangeText={setDate} editable={!saving} keyboardType="numbers-and-punctuation" />
          <Field label="أطراف الصلح" value={parties} onChangeText={setParties} editable={!saving} />
          <Field label="ملاحظات / تفاصيل الصلح" value={notes} onChangeText={setNotes} editable={!saving} multiline />
        </>
      ) : null}
      <Field label="سبب / ملاحظة التغيير (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} />
    </Sheet>
  );
}

/* ───────────── تعديل بيانات الصلح ───────────── */
export function SettlementSheet({ item, session, visible, onClose, onDone }: BaseProps) {
  const [date, setDate] = useState(''); const [parties, setParties] = useState(''); const [notes, setNotes] = useState(''); const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const id = item?.id;
  useEffect(() => {
    if (!item || !visible) return;
    setDate(isoDate(item.settlement_date) ?? ''); setParties(item.settlement_parties ?? ''); setNotes(item.settlement_notes ?? ''); setReason('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, visible]);
  const save = async () => {
    if (!item) return;
    if (!norm(date)) { Alert.alert('تنبيه', 'تاريخ الصلح مطلوب'); return; }
    setSaving(true);
    try { await updateCaseSettlement(session, item.id, { date, parties, notes }, reason); onDone(item.id, 'تم حفظ بيانات الصلح'); onClose(); }
    catch (e) { Alert.alert('تعذر الحفظ', explainError(e)); onDone(item.id, ''); }
    finally { setSaving(false); }
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="تعديل بيانات الصلح" subtitle={item ? 'قضية ' + item.case_number : ''}
      footer={<>
        <Btn label="حفظ بيانات الصلح" icon={Pencil} onPress={save} loading={saving} style={{ flex: 1 }} />
        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
      </>}>
      <Field label="تاريخ الصلح * (سنة-شهر-يوم)" value={date} onChangeText={setDate} editable={!saving} keyboardType="numbers-and-punctuation" />
      <Field label="أطراف الصلح" value={parties} onChangeText={setParties} editable={!saving} />
      <Field label="ملاحظات / تفاصيل الصلح" value={notes} onChangeText={setNotes} editable={!saving} multiline />
      <Field label="سبب التعديل (اختياري)" value={reason} onChangeText={setReason} editable={!saving} />
    </Sheet>
  );
}

/* ───────────── إحالة القضية إلى ضابط آخر ───────────── */
export function ReferSheet({ item, session, visible, onClose, onDone }: BaseProps) {
  const [officers, setOfficers] = useState<ReferralOfficer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const id = item?.id;

  useEffect(() => {
    if (!item || !visible) return;
    setOfficers(null); setFailed(false); setSel(null); setReason('');
    listReferralOfficers(session, item.id).then(setOfficers).catch((e) => { setFailed(true); Alert.alert('تنبيه', explainError(e)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, visible]);

  const cur = officers?.find((o) => o.is_current);
  const save = async () => {
    if (!item || !sel) { Alert.alert('تنبيه', 'اختر الضابط الجديد'); return; }
    setSaving(true);
    try { await referCase(session, item.id, sel, reason); onDone(item.id, 'تمت إحالة القضية إلى الضابط الجديد'); onClose(); }
    catch (e) { Alert.alert('تعذرت الإحالة', explainError(e)); onDone(item.id, ''); }
    finally { setSaving(false); }
  };

  return (
    <Sheet visible={visible} onClose={onClose} title="إحالة القضية إلى ضابط آخر" subtitle={item ? 'قضية ' + item.case_number + ' • الحالي: ' + (cur?.username ?? 'غير مسند') : ''}
      footer={<>
        <Btn label="إحالة القضية" icon={UserCog} onPress={save} loading={saving} disabled={!sel} style={{ flex: 1 }} />
        <Btn label="إلغاء" variant="ghost" onPress={onClose} disabled={saving} />
      </>}>
      {officers === null && !failed ? <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>جارٍ تحميل الضباط…</Text> : null}
      {officers && officers.length === 0 ? <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>لا يوجد ضباط مؤهلون لاستلام هذه القضية.</Text> : null}
      <View style={{ gap: 8, marginBottom: 14 }}>
        {(officers ?? []).map((o) => {
          const on = sel === o.id;
          return (
            <Card key={o.id} accent={on ? Palette.cyan : undefined} onPress={o.is_current ? undefined : () => setSel(o.id)} label={'اختيار الضابط ' + o.username}>
              <View style={{ flexDirection: ROW, alignItems: 'center', justifyContent: 'space-between', opacity: o.is_current ? 0.6 : 1 }}>
                <View style={{ flex: 1 }}>
                  <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'right' }]}>{o.username}</Text>
                  <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right' }]}>{roleLabel(o.role)}{o.department_name ? ' • ' + o.department_name : ''}</Text>
                </View>
                {o.is_current ? <Pill label="المسؤول حالياً" color={Palette.gold} /> : on ? <Check color={Palette.cyan} size={18} /> : null}
              </View>
            </Card>
          );
        })}
      </View>
      <Field label="سبب الإحالة (اختياري، يُحفظ في السجل)" value={reason} onChangeText={setReason} editable={!saving} multiline />
    </Sheet>
  );
}
