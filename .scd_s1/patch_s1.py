# -*- coding: utf-8 -*-
import sys, io, os

def rd(p):
    with io.open(p, encoding='utf-8', newline='') as f:
        return f.read()

def wr(p, s):
    with io.open(p, 'w', encoding='utf-8', newline='') as f:
        f.write(s)

def sub(s, old, new, label, expect=1):
    c = s.count(old)
    if c != expect:
        print('✘ تعذر العثور على الموضع المطلوب (%s): وُجد %d بدل %d' % (label, c, expect))
        sys.exit(2)
    return s.replace(old, new)

MARK = 'SECURECASEDESK_WIN_S1'

p = 'src/modules/detainees/detainees-form.ts'
s = rd(p)
if MARK not in s:
    s = sub(s,
        "    if (referral > endToday.getTime()) return fail('تاريخ الإحالة لا يمكن أن يكون في المستقبل');\n",
        "    // " + MARK + ": تاريخ الإحالة إلى النيابة/المحكمة قد يكون مستقبلياً (موعد إحالة مجدول). يبقى منع سبق تاريخ الدخول.\n",
        'form-future-referral')
    wr(p, s)
    print('✔ detainees-form.ts: قبول تاريخ إحالة مستقبلي')
else:
    print('• detainees-form.ts: مُطبَّق مسبقاً')

p = 'desktop/shims/expo-sqlite.ts'
s = rd(p)
if MARK not in s:
    s = sub(s,
        "import { getBridge, parseScdError, SCD_CHANNELS } from './bridge-contract';\n",
        "import { getBridge, parseScdError, SCD_CHANNELS } from './bridge-contract';\nimport { createTxQueue } from './tx-queue';\n",
        'sqlite-import')
    s = sub(s,
        "  private closed = false;\n",
        "  private closed = false;\n  // " + MARK + ": معاملة واحدة فقط في كل مرة على الاتصال نفسه (التدقيق/المزامنة/الحفظ كانت تتصادم: «توجد معاملة نشطة بالفعل»).\n  private readonly txQueue = createTxQueue();\n",
        'sqlite-field')
    s = sub(s,
        "  async withTransactionAsync(task: () => Promise<void>): Promise<void> {\n    const handle = this.live();\n",
        "  async withTransactionAsync(task: () => Promise<void>): Promise<void> {\n    return this.txQueue.run(() => this.runTransaction(task));\n  }\n  private async runTransaction(task: () => Promise<void>): Promise<void> {\n    const handle = this.live();\n",
        'sqlite-tx')
    wr(p, s)
    print('✔ expo-sqlite.ts: تسلسل المعاملات')
else:
    print('• expo-sqlite.ts: مُطبَّق مسبقاً')

p = 'src/app/(tabs)/detainees.tsx'
s = rd(p)
if MARK in s:
    print('• detainees.tsx: مُطبَّق مسبقاً')
    sys.exit(0)

s = sub(s, "function endOfToday(): number {",
"""// SECURECASEDESK_WIN_S1: لا نخفي سبب الفشل؛ يظهر مقتطف قصير من الرسالة الحقيقية ليسهل تشخيصه.
function errDetail(msg: string): string {
  const m = String(msg || '').replace(/\\s+/g, ' ').trim().slice(0, 140);
  return m ? '\\n[' + m + ']' : '';
}

function endOfToday(): number {""", 'errDetail')

s = sub(s, "  const [cError, setCError] = useState('');\n",
"""  const [cError, setCError] = useState('');
  // SECURECASEDESK_WIN_S1: تأكيد داخل النافذة نفسها (بدل Alert فوق Modal) + قفل ضد النقر المزدوج + رسالة نجاح داخل الملف.
  const [aConfirm, setAConfirm] = useState(false);
  const [cConfirm, setCConfirm] = useState(false);
  const [notice, setNotice] = useState('');
  const aPending = useRef<{ ts: number; reason: string; target: CategoryRow | null; newAuthority: string } | null>(null);
  const cPending = useRef<{ field: CorrectionField; previous: string; next: string; reason: string } | null>(null);
  const aLock = useRef(false);
  const cLock = useRef(false);
""", 'states')

s = sub(s, "    setTab('overview');\n    setDetailId(id);\n", "    setTab('overview');\n    setNotice('');\n    setDetailId(id);\n", 'openDetail-notice')
s = sub(s, "  const closeDetail = () => {\n    if (aSaving) return;\n    setAction(null);\n",
           "  const closeDetail = () => {\n    if (aSaving) return;\n    setNotice('');\n    setAConfirm(false);\n    setAction(null);\n", 'closeDetail')

s = sub(s, "    setAError('');\n    setAAuthority(detail.detaining_authority);\n    setACategoryId(detail.category_id);\n    setAction(type);\n",
           "    setAError('');\n    setAConfirm(false);\n    aPending.current = null;\n    setNotice('');\n    setAAuthority(detail.detaining_authority);\n    setACategoryId(detail.category_id);\n    setAction(type);\n", 'openAction')
s = sub(s, "  const closeAction = () => {\n    if (aSaving) return;\n    setShowTransferPicker(false);\n    setAction(null);\n  };\n",
           "  const closeAction = () => {\n    if (aSaving) return;\n    setShowTransferPicker(false);\n    setAConfirm(false);\n    aPending.current = null;\n    setAction(null);\n  };\n", 'closeAction')

s = sub(s, "    if (!action || !detail || !user || !canAdd) return;\n    const type = action;\n    setASaving(true);\n",
           "    if (!action || !detail || !user || !canAdd) return;\n    if (aLock.current) return; // منع تكرار الحفظ بالنقر المزدوج\n    aLock.current = true;\n    const type = action;\n    setASaving(true);\n", 'persistAction-lock')
s = sub(s, "      setShowTransferPicker(false);\n      setAction(null);\n      await refreshAfterAction(detail.id);\n      Alert.alert('تم الحفظ', type === 'release' ? 'تم تسجيل الإفراج بنجاح' : 'تم تسجيل النقل بنجاح');\n",
           "      setShowTransferPicker(false);\n      setAConfirm(false);\n      aPending.current = null;\n      setAction(null);\n      await refreshAfterAction(detail.id);\n      setNotice(type === 'release' ? 'تم تسجيل الإفراج بنجاح وتحديث حالة المحتجز والسجل التاريخي' : 'تم تسجيل النقل بنجاح وتحديث الفئة وجهة الحجز والسجل التاريخي');\n", 'persistAction-success')
s = sub(s, "      console.error('[Detainees] action error:', e);\n      const msg = String((e as Error)?.message ?? '');\n",
           "      console.error('[Detainees] action error:', e);\n      setAConfirm(false);\n      const msg = String((e as Error)?.message ?? '');\n", 'persistAction-catch')
s = sub(s, "        setAError('تعذر الحفظ ولم يتم تسجيل أي بيانات، حاول مرة أخرى');\n      }\n    } finally {\n      setASaving(false);\n    }\n  };\n\n  const submitAction",
           "        setAError('تعذر الحفظ ولم يتم تسجيل أي بيانات، حاول مرة أخرى' + errDetail(msg));\n      }\n    } finally {\n      aLock.current = false;\n      setASaving(false);\n    }\n  };\n\n  const submitAction", 'persistAction-finally')

s = sub(s,
"""    const reason = aReason.trim();
    const chosenTarget = target;
    Alert.alert(
      action === 'release' ? 'تأكيد الإفراج' : 'تأكيد النقل',
      'سيتم تسجيل الحركة في السجل التاريخي ولا يمكن حذفها لاحقاً. هل تريد المتابعة؟',
      [
        { text: 'إلغاء', style: 'cancel' },
        { text: 'تأكيد', onPress: () => persistAction(ts, reason, chosenTarget, newAuthority) },
      ]
    );
  };
""",
"""    const reason = aReason.trim();
    aPending.current = { ts, reason, target, newAuthority };
    setAConfirm(true);
  };

  const confirmAction = () => {
    const p = aPending.current;
    if (!p || aSaving) return;
    void persistAction(p.ts, p.reason, p.target, p.newAuthority);
  };

  const actionSummary = (): string => {
    const p = aPending.current;
    if (!p || !detail) return '';
    if (action === 'release') {
      return 'سيتم تسجيل إفراج «' + detail.full_name + '» بتاريخ ' + formatDate(p.ts) + ' (نوع الخروج: ' + (aExitType ?? '') + '). لا يمكن حذف الحركة أو تعديلها لاحقاً.';
    }
    return 'سيتم نقل «' + detail.full_name + '» إلى «' + (p.target?.name ?? '') + '»' + (p.newAuthority ? ' - ' + p.newAuthority : '') + ' بتاريخ ' + formatDate(p.ts) + '. لا يمكن حذف الحركة أو تعديلها لاحقاً.';
  };
""", 'submitAction-confirm')

s = sub(s, "    setCReason('');\n    setCError('');\n    setShowCorrection(true);\n",
           "    setCReason('');\n    setCError('');\n    setCConfirm(false);\n    cPending.current = null;\n    setNotice('');\n    setShowCorrection(true);\n", 'openCorrection')
s = sub(s, "  const closeCorrection = () => {\n    if (cSaving) return;\n    setShowCorrection(false);\n  };\n",
           "  const closeCorrection = () => {\n    if (cSaving) return;\n    setCConfirm(false);\n    cPending.current = null;\n    setShowCorrection(false);\n  };\n", 'closeCorrection')
s = sub(s, "    if (!detail || !user || !canCorrect) return;\n    const detaineeId = detail.id;\n    setCSaving(true);\n",
           "    if (!detail || !user || !canCorrect) return;\n    if (cLock.current) return; // منع تكرار الحفظ بالنقر المزدوج\n    cLock.current = true;\n    const detaineeId = detail.id;\n    setCSaving(true);\n", 'persistCorrection-lock')
s = sub(s, "      setShowCorrection(false);\n      await refreshAfterAction(detaineeId);\n      Alert.alert('تم الحفظ', 'تم تسجيل التصحيح وحفظ القيمة السابقة في السجل');\n",
           "      setShowCorrection(false);\n      setCConfirm(false);\n      cPending.current = null;\n      await refreshAfterAction(detaineeId);\n      setNotice('تم تسجيل التصحيح وحفظ القيمة السابقة والجديدة في سجل التصحيحات');\n", 'persistCorrection-success')
s = sub(s, "      console.error('[Detainees] correction error:', e);\n      const msg = String((e as Error)?.message ?? '');\n",
           "      console.error('[Detainees] correction error:', e);\n      setCConfirm(false);\n      const msg = String((e as Error)?.message ?? '');\n", 'persistCorrection-catch')
s = sub(s, "        setCError('تعذر الحفظ ولم يتم تسجيل أي بيانات، حاول مرة أخرى');\n      }\n    } finally {\n      setCSaving(false);\n    }\n  };\n",
           "        setCError('تعذر الحفظ ولم يتم تسجيل أي بيانات، حاول مرة أخرى' + errDetail(msg));\n      }\n    } finally {\n      cLock.current = false;\n      setCSaving(false);\n    }\n  };\n", 'persistCorrection-finally')
s = sub(s,
"""    setCError('');
    const field = cField;
    Alert.alert(
      'تأكيد التصحيح',
      'ستُحفظ القيمة السابقة في سجل التصحيحات ولا يمكن تعديله أو حذفه لاحقاً. هل تريد المتابعة؟',
      [
        { text: 'إلغاء', style: 'cancel' },
        { text: 'تأكيد', onPress: () => persistCorrection(field, previous, next, reason) },
      ]
    );
  };
""",
"""    setCError('');
    cPending.current = { field: cField, previous, next, reason };
    setCConfirm(true);
  };

  const confirmCorrection = () => {
    const p = cPending.current;
    if (!p || cSaving) return;
    void persistCorrection(p.field, p.previous, p.next, p.reason);
  };
""", 'submitCorrection-confirm')

s = sub(s,
"""              <Text style={[Type.caption, { color: Colors.textMuted }]}>{'مدة الاحتجاز: ' + durationText(detail.admission_date, detail.release_date)}</Text>
            </View>
""",
"""              <Text style={[Type.caption, { color: Colors.textMuted }]}>{'مدة الاحتجاز: ' + durationText(detail.admission_date, detail.release_date)}</Text>
            </View>
            {notice ? <NoteBanner icon={Check} color={Palette.green} text={notice} /> : null}
""", 'detail-notice')

s = sub(s,
"""        footer={<>
          <ActionBtn label={action === 'release' ? 'تسجيل الإفراج' : 'تسجيل النقل'} icon={Check} solid
            color={action === 'release' ? Palette.green : Palette.blue} onPress={submitAction} loading={aSaving} />
          <Btn label="إلغاء" variant="ghost" onPress={closeAction} disabled={aSaving} />
        </>}>""",
"""        footer={<>
          <ActionBtn label={aConfirm ? 'تأكيد وحفظ نهائي' : (action === 'release' ? 'تسجيل الإفراج' : 'تسجيل النقل')} icon={Check} solid
            color={action === 'release' ? Palette.green : Palette.blue} onPress={aConfirm ? confirmAction : submitAction} loading={aSaving} />
          <Btn label={aConfirm ? 'رجوع للتعديل' : 'إلغاء'} variant="ghost" onPress={aConfirm ? () => setAConfirm(false) : closeAction} disabled={aSaving} />
        </>}>""", 'action-footer')
s = sub(s,
"""          text="تُسجَّل الحركة في السجل التاريخي ولا يمكن حذفها أو تعديلها لاحقاً." />
        {action === 'transfer' ? (""",
"""          text="تُسجَّل الحركة في السجل التاريخي ولا يمكن حذفها أو تعديلها لاحقاً." />
        {aConfirm ? (
          <NoteBanner icon={Check} color={action === 'release' ? Palette.green : Palette.blue} text={actionSummary()} />
        ) : (<>
        {action === 'transfer' ? (""", 'action-body-open')
s = sub(s,
"""        <Field label="السبب" value={aReason} onChangeText={setAReason} editable={!aSaving} placeholder="اختياري" />
      </Sheet>""",
"""        <Field label="السبب" value={aReason} onChangeText={setAReason} editable={!aSaving} placeholder="اختياري" />
        </>)}
      </Sheet>""", 'action-body-close')

s = sub(s,
"""        footer={<>
          <ActionBtn label="حفظ التصحيح" icon={Check} solid color={Palette.gold} onPress={submitCorrection} loading={cSaving} />
          <Btn label="إلغاء" variant="ghost" onPress={closeCorrection} disabled={cSaving} />
        </>}>""",
"""        footer={<>
          <ActionBtn label={cConfirm ? 'تأكيد وحفظ نهائي' : 'حفظ التصحيح'} icon={Check} solid color={Palette.gold} onPress={cConfirm ? confirmCorrection : submitCorrection} loading={cSaving} />
          <Btn label={cConfirm ? 'رجوع للتعديل' : 'إلغاء'} variant="ghost" onPress={cConfirm ? () => setCConfirm(false) : closeCorrection} disabled={cSaving} />
        </>}>""", 'corr-footer')
s = sub(s,
"""        <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 8 }]}>الحقل المراد تصحيحه</Text>""",
"""        {cConfirm ? (
          <NoteBanner icon={Check} color={Palette.gold}
            text={'سيتم تصحيح «' + fieldLabel(cPending.current?.field ?? cField) + '» من «' + (cPending.current?.previous ?? '') + '» إلى «' + (cPending.current?.next ?? '') + '» (السبب: ' + (cPending.current?.reason ?? '') + '). تبقى القيمة السابقة محفوظة في سجل التصحيحات ولا يمكن تعديله أو حذفه.'} />
        ) : (<>
        <Text style={[Type.h3, { color: Colors.textPrimary, textAlign: 'right', marginBottom: 8 }]}>الحقل المراد تصحيحه</Text>""", 'corr-body-open')
s = sub(s,
"""        <Field label="سبب التصحيح *" value={cReason} onChangeText={setCReason} editable={!cSaving} placeholder="مثال: خطأ في الإدخال" />
      </Sheet>""",
"""        <Field label="سبب التصحيح *" value={cReason} onChangeText={setCReason} editable={!cSaving} placeholder="مثال: خطأ في الإدخال" />
        </>)}
      </Sheet>""", 'corr-body-close')

s = sub(s, 'label="تاريخ إحالة الملف إلى النيابة (اختياري)"', 'label="تاريخ إحالة الملف إلى النيابة أو المحكمة (اختياري، يُقبل تاريخ مستقبلي)"', 'referral-label')

s = s.replace("import React, { useState,", "// " + MARK + ": القسم 1 (إفراج/نقل/تصحيح بتأكيد داخل النافذة + قفل النقر المزدوج + رسائل نجاح/خطأ واضحة)\nimport React, { useState,", 1)
wr(p, s)
print('✔ detainees.tsx: إفراج/نقل/تصحيح')
