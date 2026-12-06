// SECURECASEDESK_DETAINEES_V22_S9 - شاشة استيراد ملف معلومية السجناء (xlsx): اختيار الملف ← تجربة جافة ← تأكيد ← كتابة.
import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, Alert, ActivityIndicator } from 'react-native';
import { useRouter } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { FileSpreadsheet, ArrowLeft, FolderOpen, Check, AlertTriangle } from 'lucide-react-native';
import { Colors, Palette, Type } from '@/constants/theme';
import { ROW } from '@/constants/rtl';
import { useAuth } from '@/context/AuthContext';
import { can } from '@/security/permissions';
import type { Session } from '@/security/guard';
import { Screen, PageHeader, IconBtn, Card, Btn, SectionTitle } from '@/components/ui/Kit';
import { EmptyState } from '@/components/ui/States';
import { planImport, excludeRecords, type ImportPlan, type RunResult, type ExistingDuplicates } from '@/modules/detainees/excel-import';
import { readXlsxWorkbook } from '@/modules/detainees/xlsx-zip';
import { FIELD_LABELS, type SheetInfo } from '@/modules/detainees/xlsx-reader';
import { importDetaineesPlan, checkImportDuplicates } from '@/services/detainees-actions.service';

type Stage = 'idle' | 'reading' | 'ready' | 'running' | 'done';

function StatRow({ label, value, color }: { label: string; value: number | string; color?: string }) {
  return (
    <View style={{ flexDirection: ROW, justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 }}>
      <Text style={[Type.body, { color: Colors.textMuted }]}>{label}</Text>
      <Text style={[Type.bodyLg, { color: color ?? Colors.textPrimary }]}>{String(value)}</Text>
    </View>
  );
}

function errorText(e: unknown): string {
  const msg = String((e as Error)?.message ?? '');
  if (msg.includes('XLSX_LEGACY_OR_ENCRYPTED')) return 'الملف بصيغة Excel القديمة (xls) أو محمي بكلمة مرور. افتحه في Excel ثم احفظه بصيغة «مصنف Excel (xlsx)» بدون كلمة مرور وأعد المحاولة.';
  if (msg.includes('XLSX_INVALID')) return 'الملف تالف أو ليس بصيغة xlsx، ولا يمكن فتحه. جرّب فتحه في Excel وحفظه من جديد.';
  if (msg.includes('XLSX_NO_SHEET')) return 'لا توجد ورقة بيانات قابلة للقراءة داخل الملف.';
  if (msg.includes('XLSX_EMPTY')) return 'الملف سليم لكنه لا يحتوي أي صف بيانات (الورقة فارغة أو فيها عناوين فقط).';
  if (msg.includes('FORBIDDEN')) return 'ليست لديك صلاحية الاستيراد';
  if (msg.includes('IMPORT_ALREADY_DONE')) return 'سبق استيراد ملف في هذا الجهاز';
  if (msg.includes('IMPORT_EMPTY')) return 'لا توجد سجلات للاستيراد بعد الاستبعاد';
  return 'تعذر إكمال العملية بسبب خطأ تقني، ولم تُكتب أي بيانات (تم التراجع عن كل شيء).';
}

export default function DetaineesImportScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const allowed = !!user && can(user.role, 'detainees.manage');
  const session = useMemo<Session | null>(() => (user ? { userId: user.id, role: user.role } : null), [user?.id, user?.role]);

  const [stage, setStage] = useState<Stage>('idle');
  const [fileName, setFileName] = useState('');
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [info, setInfo] = useState<SheetInfo | null>(null);
  const [dups, setDups] = useState<ExistingDuplicates | null>(null);
  const [finalPlan, setFinalPlan] = useState<ImportPlan | null>(null);
  const [error, setError] = useState('');

  const pick = async () => {
    setError('');
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
      if (res.canceled || !res.assets || res.assets.length === 0) return;
      const a = res.assets[0];
      setFileName(a.name ?? '');
      setStage('reading');
      await new Promise((r) => setTimeout(r, 60)); // يترك الواجهة ترسم حالة «جارٍ القراءة»
      const bytes = await new File(a.uri).bytes();
      const wb = readXlsxWorkbook(bytes);
      if (wb.rows.length === 0) throw new Error('XLSX_EMPTY');
      const p = planImport(wb.rows);
      let d: ExistingDuplicates | null = null;
      try { d = session ? await checkImportDuplicates(session, p) : null; } catch (e) { console.error('[DetaineesImport] duplicate check skipped:', e); }
      setInfo(wb.info);
      setDups(d);
      setPlan(p);
      setStage('ready');
    } catch (e) {
      console.error('[DetaineesImport] read error:', e);
      setError(errorText(e));
      setStage('idle');
    }
  };

  const run = async (skipExact: boolean) => {
    if (!plan || !session) return;
    setStage('running');
    setError('');
    try {
      const toWrite = skipExact && dups && dups.exact.length
        ? excludeRecords(plan, new Set(dups.exact.map((x) => x.excelRow)), 'مطابق تماماً لسجل موجود (الاسم وتاريخ الإيداع) — لم يُستورد')
        : plan;
      const r = await importDetaineesPlan(session, toWrite);
      setFinalPlan(toWrite);
      setResult(r);
      setStage('done');
    } catch (e) {
      console.error('[DetaineesImport] run error:', e);
      setError(errorText(e));
      setStage('ready');
    }
  };

  const confirm = () => {
    if (!plan) return;
    const base = 'سيُكتب ' + plan.summary.imported + ' سجلاً (أشخاص وفترات احتجاز وحركات) في عملية واحدة؛ إن حدث خطأ تقني يُتراجَع عن كل شيء ولا يُكتب شيء. لا يُحذف ولا يُعدَّل أي سجل موجود، ولا يُدمج شخصان بتشابه الأسماء. يُنصح بأخذ نسخة احتياطية أولاً.';
    const n = dups?.exact.length ?? 0;
    if (n > 0) {
      Alert.alert(
        'تأكيد الاستيراد',
        base + '\n\nتنبيه: ' + n + ' سجلاً مطابقاً تماماً (الاسم وتاريخ الإيداع) لسجلات موجودة. اختر ما تريد:',
        [
          { text: 'إلغاء', style: 'cancel' },
          { text: 'استيراد الكل', onPress: () => { void run(false); } },
          { text: 'تخطي المطابق تماماً', onPress: () => { void run(true); } },
        ]
      );
      return;
    }
    Alert.alert('تأكيد الاستيراد', base, [{ text: 'إلغاء', style: 'cancel' }, { text: 'استيراد', onPress: () => { void run(false); } }]);
  };

  const reset = () => { setPlan(null); setResult(null); setInfo(null); setDups(null); setFinalPlan(null); setError(''); setFileName(''); setStage('idle'); };
  const s = plan?.summary;

  return (
    <Screen>
      <PageHeader title="استيراد معلومية السجناء" subtitle="من ملف إكسل بصيغة xlsx" icon={FileSpreadsheet} color={Palette.gold}
        actions={<IconBtn icon={ArrowLeft} label="رجوع" onPress={() => router.back()} />} />
      {!allowed ? (
        <EmptyState title="غير مصرح" hint="الاستيراد متاح لمن يملك صلاحية إدارة المحتجزين فقط." />
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 56, gap: 12 }}>
          {error ? (
            <Card accent={Palette.red}>
              <View style={{ flexDirection: ROW, alignItems: 'center', gap: 8 }}>
                <AlertTriangle color={Palette.red} size={18} />
                <Text style={[Type.body, { color: Palette.red, flex: 1, textAlign: 'right' }]}>{error}</Text>
              </View>
            </Card>
          ) : null}

          {stage === 'idle' ? (
            <>
              <Card>
                <Text style={[Type.body, { color: Colors.textPrimary, textAlign: 'right' }]}>
                  اختر ملف Excel (xlsx). يتعرّف النظام على الأعمدة بأسمائها مهما اختلف ترتيبها، ولا يرفض أي صف مقروء بسبب نقص بياناته: تُترك الحقول الناقصة أو تُسجَّل «غير محدد» مع تنبيه في ملاحظات السجل. تظهر لك نتيجة فحص كاملة قبل كتابة أي شيء، ولا يُدمج شخصان بتشابه الأسماء.
                </Text>
              </Card>
              <Btn label="اختيار ملف" icon={FolderOpen} onPress={() => { void pick(); }} />
            </>
          ) : null}

          {stage === 'reading' || stage === 'running' ? (
            <Card>
              <View style={{ alignItems: 'center', gap: 12, paddingVertical: 12 }}>
                <ActivityIndicator size="large" color={Palette.cyan} />
                <Text style={[Type.bodyLg, { color: Colors.textPrimary, textAlign: 'center' }]}>
                  {stage === 'reading' ? 'جارٍ قراءة الملف وفحصه...' : 'جارٍ الاستيراد، قد يستغرق دقائق. لا تغلق التطبيق.'}
                </Text>
                {fileName ? <Text style={[Type.caption, { color: Colors.textMuted }]}>{fileName}</Text> : null}
              </View>
            </Card>
          ) : null}

          {stage === 'ready' && s ? (
            <>
              <SectionTitle title="نتيجة الفحص الأولي" top={0} hint={fileName} />
              {info ? (
                <Card>
                  <StatRow label="الورقة المقروءة" value={info.sheetName || '—'} />
                  <StatRow label="طريقة قراءة الأعمدة" value={info.mode === 'header' ? 'بحسب عناوين الأعمدة (صف ' + info.headerRow + ')' : 'التخطيط القديم الثابت (لا عناوين)'} />
                  {info.mode === 'header' ? <StatRow label="أعمدة تمت مطابقتها" value={info.mapped.length + ' من ' + Object.keys(FIELD_LABELS).length} /> : null}
                  <StatRow label="صفوف فارغة تم تجاهلها" value={info.emptyRowsIgnored} />
                </Card>
              ) : null}
              {info && info.mode === 'header' && info.missingKeyFields.length ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 4 }]}>أعمدة مهمة غير موجودة في الملف</Text>
                  <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>
                    {info.missingKeyFields.map((f) => FIELD_LABELS[f]).join('، ')} — سيُستورد الملف مع ترك هذه الحقول «غير محدد» وتنبيه في الملاحظات.
                  </Text>
                </Card>
              ) : null}
              {info && info.extraHeaders.length ? (
                <Card>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 4 }]}>أعمدة غير معروفة للنظام</Text>
                  <Text style={[Type.body, { color: Colors.textMuted, textAlign: 'right' }]}>
                    {info.extraHeaders.join('، ')} — لن تُهمل: قيمها تُحفظ في ملاحظات كل سجل.
                  </Text>
                </Card>
              ) : null}
              <Card>
                <StatRow label="صفوف الملف" value={s.total} />
                <StatRow label="سيُستورد" value={s.imported} color={Palette.green} />
                <StatRow label="لا يزالون محتجزين" value={s.held} />
                <StatRow label="مفرج عنهم أو منقولون" value={s.released} />
                <StatRow label="سجلات ببيانات ناقصة (تُستورد مع تنبيه)" value={s.incomplete} color={s.incomplete ? Palette.gold : undefined} />
                <StatRow label="صفوف لا يمكن استيرادها" value={s.skipped.length} color={s.skipped.length ? Palette.gold : undefined} />
                <StatRow label="أسماء متطابقة داخل الملف (لم تُدمج)" value={s.duplicateNames} color={s.duplicateNames ? Palette.gold : undefined} />
                <StatRow label="أرقام هوية متطابقة داخل الملف" value={s.duplicateIds} color={s.duplicateIds ? Palette.gold : undefined} />
                <StatRow label="تداخل زمني" value={s.overlaps} color={s.overlaps ? Palette.gold : undefined} />
                <StatRow label="أنواع خروج غير مصنفة" value={s.exitUnclassified} />
              </Card>
              {Object.keys(s.missingByField).length ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>بيانات ناقصة حسب الحقل</Text>
                  {Object.entries(s.missingByField).map(([k, v]) => <StatRow key={k} label={k} value={v} />)}
                </Card>
              ) : null}
              {dups && (dups.exact.length || dups.sameName || dups.sameIdentity) ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>تكرارات محتملة مع سجلات موجودة في النظام</Text>
                  <StatRow label="مطابقة تماماً (الاسم + تاريخ الإيداع)" value={dups.exact.length} color={dups.exact.length ? Palette.gold : undefined} />
                  <StatRow label="الاسم نفسه بتاريخ إيداع مختلف" value={dups.sameName} />
                  <StatRow label="نوع ورقم هوية متطابقان" value={dups.sameIdentity} />
                  <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginTop: 6 }]}>
                    لا يُدمج أي سجل تلقائياً. عند التأكيد يمكنك استيراد الكل أو تخطي المطابق تماماً.
                  </Text>
                </Card>
              ) : null}
              {Object.keys(s.byCategory).length ? (
                <Card>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>حسب الفئة</Text>
                  {Object.entries(s.byCategory).map(([k, v]) => <StatRow key={k} label={k} value={v} />)}
                </Card>
              ) : null}
              {s.warnings.length ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>تنبيهات ({s.warnings.length} سجلاً — أول 10)</Text>
                  {s.warnings.slice(0, 10).map((x) => (
                    <Text key={x.excelRow} style={[Type.caption, { color: Colors.textMuted, textAlign: 'right', marginBottom: 4 }]}>
                      صف {x.excelRow}{x.name ? ' (' + x.name + ')' : ''}: {x.notes.slice(0, 2).join('؛ ')}{x.notes.length > 2 ? ' …' : ''}
                    </Text>
                  ))}
                </Card>
              ) : null}
              {s.skipped.length ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>صفوف لا يمكن استيرادها (أول 10)</Text>
                  {s.skipped.slice(0, 10).map((x) => (
                    <Text key={x.excelRow} style={[Type.caption, { color: Colors.textMuted, textAlign: 'right' }]}>
                      صف {x.excelRow}: {x.reason}
                    </Text>
                  ))}
                </Card>
              ) : null}
              <Btn label="تأكيد الاستيراد" icon={Check} onPress={confirm} disabled={s.imported === 0} />
              <Btn label="اختيار ملف آخر" variant="ghost" onPress={reset} />
            </>
          ) : null}

          {stage === 'done' && result ? (
            <>
              <Card accent={Palette.green}>
                <Text style={[Type.h2, { color: Palette.green, textAlign: 'right', marginBottom: 8 }]}>تقرير الاستيراد</Text>
                <StatRow label="تم استيرادها" value={result.periods} color={Palette.green} />
                <StatRow label="أشخاص" value={result.persons} />
                <StatRow label="فترات احتجاز" value={result.periods} />
                <StatRow label="حركات" value={result.movements} />
                {finalPlan ? <StatRow label="سُجّلت ببيانات ناقصة مع تنبيه" value={finalPlan.summary.incomplete} color={finalPlan.summary.incomplete ? Palette.gold : undefined} /> : null}
                {finalPlan ? <StatRow label="تعذر أو تُخطّي استيرادها" value={finalPlan.summary.skipped.length} color={finalPlan.summary.skipped.length ? Palette.gold : undefined} /> : null}
                {result.renamedReferences.length ? <StatRow label="أرقام مرجعية عُدّلت لأنها موجودة مسبقاً" value={result.renamedReferences.length} color={Palette.gold} /> : null}
                {result.categoriesCreated.length ? <StatRow label="فئات أُنشئت" value={result.categoriesCreated.join('، ')} /> : null}
              </Card>
              {finalPlan && finalPlan.summary.skipped.length ? (
                <Card accent={Palette.gold}>
                  <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 6 }]}>صفوف لم تُستورد وأسبابها (أول 15)</Text>
                  {finalPlan.summary.skipped.slice(0, 15).map((x) => (
                    <Text key={x.excelRow} style={[Type.caption, { color: Colors.textMuted, textAlign: 'right' }]}>
                      صف {x.excelRow}{x.name ? ' (' + x.name + ')' : ''}: {x.reason}
                    </Text>
                  ))}
                </Card>
              ) : null}
              <Text style={[Type.caption, { color: Colors.textMuted, textAlign: 'right' }]}>
                تنبيهات كل سجل محفوظة في خانة ملاحظاته تحت «تنبيه استيراد» لتتم مراجعتها وتصحيحها.
              </Text>
              <Btn label="العودة إلى المحتجزين" onPress={() => router.back()} />
            </>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}
