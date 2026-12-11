// SECURECASEDESK_CORRESPONDENCE_V1 — قائمة صادر/وارد القضية (للقراءة) داخل تبويب «الصادر والوارد» في تفاصيل القضية.
// التسجيل والتعديل والمتابعة من تبويب «الصادر والوارد» الرئيسي.
import React, { useEffect, useState } from 'react';
import { View, Text } from 'react-native';
import { ArrowUpRight, Inbox, Repeat } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { Colors, Palette, Type } from '@/constants/theme';
import { ROW } from '@/constants/rtl';
import { can } from '@/security/permissions';
import type { Session } from '@/security/guard';
import { listCorrespondence, type CorrespondenceItem } from '@/services/correspondence.service';
import { isoDate } from '@/modules/cases/cases-actions';
import { Card, Pill, Btn } from '@/components/ui/Kit';
import { EmptyState } from '@/components/ui/States';

export default function CaseCorrespondenceList({ caseId, session, role, onNavigate }: { caseId: string; session: Session | null; role: string | null | undefined; onNavigate?: () => void }) {
  const router = useRouter();
  const [rows, setRows] = useState<CorrespondenceItem[] | null>(null);
  const allowed = can(role, 'correspondence.view');
  useEffect(() => {
    let live = true;
    if (!allowed || !session) { setRows([]); return; }
    setRows(null);
    listCorrespondence(session, { caseId, status: 'all' }).then((r) => { if (live) setRows(r); }).catch(() => { if (live) setRows([]); });
    return () => { live = false; };
  }, [caseId, session, allowed]);
  if (!allowed) return null;
  return (
    <View style={{ gap: 10 }}>
      {rows === null ? null : rows.length === 0 ? (
        <EmptyState compact icon={Repeat} title="لا توجد معاملات مرتبطة بهذه القضية" hint="سجّل الصادر والوارد من تبويب «الصادر والوارد» واربطه بالقضية." color={Palette.blue} />
      ) : rows.map((r) => {
        const c = r.direction === 'out' ? Palette.blue : Palette.green;
        const Icon = r.direction === 'out' ? ArrowUpRight : Inbox;
        const d = isoDate(r.doc_date);
        return (
          <Card key={r.id} accent={c}>
            <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8, marginBottom: 6 }}>
              <Icon color={c} size={16} />
              <Text style={[Type.h3, { color: Colors.textPrimary, flex: 1, textAlign: 'right' }]} numberOfLines={1}>{(r.direction === 'out' ? 'صادر' : 'وارد') + ' رقم ' + r.ref_number}</Text>
              <Pill label={r.status} color={c} />
            </View>
            <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]} numberOfLines={2}>{r.subject}</Text>
            <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 6 }]}>{r.entity + ' • ' + (d ? d.split('-').join('/') : '—')}</Text>
          </Card>
        );
      })}
      <Btn label="إدارة الصادر والوارد" icon={Repeat} variant="ghost" onPress={() => { onNavigate?.(); router.push('/correspondence' as never); }} />
    </View>
  );
}
