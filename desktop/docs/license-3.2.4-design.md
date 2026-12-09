# الجزء 3.2.4 — حساب مدة الثلاثين يوماً

## الطريقة الموحّدة (دالة واحدة: `computePeriod` في `electron/lib/license-period.cjs`)
- `validFrom = activatedAt` (لحظة نجاح التفعيل الأول — لا قبلها).
- `validUntil = validFrom + durationDays × 86 400 000 ms` بتوقيت UTC. اليوم ثابت 24 ساعة، فلا أثر للتوقيت الصيفي ولا لمنطقة الجهاز.
- الفترة نصف مفتوحة `[validFrom, validUntil)`: عند `validUntil` بالضبط تُعتبر منتهية.
- الأيام المتبقية = سقف (المتبقي ÷ يوم): لحظة التفعيل = 30، آخر لحظة قبل الانتهاء = 1، بعد الانتهاء = 0. لا تزيد أبداً مع مرور الوقت.
- المنتهية حالة **محسوبة وقت القراءة**؛ لا يُكتب `status` على القرص عند الانتهاء.

## ما تغيّر في الملفات
| الملف | التغيير |
|---|---|
| `license-period.cjs` (جديد) | `computePeriod` `verifyPeriod` `evaluatePeriod` `createRecordBuilder` `assertPeriodUnchanged` |
| `license-activation.cjs` | خيار `buildRecord` (يُنشئ سجل schema 2 كاملاً)، و`getStatus` يُرجع `period`، وطور جديد `PERIOD_INVALID`. بدون `buildRecord` يبقى سلوك 3.2.1 كما كان |
| `license-record-store.cjs` | `replace(next, opts)` يرفض تغيير الفترة إلا بـ `{ renewal: true }` |
| `record-3.2.3.test.mjs` | اختبار `replace` أصبح يمرّر `{ renewal: true }` عند تمديد `validUntil` عمداً |

## منع إعادة الضبط والتمديد
- إعادة التشغيل: لا كتابة إطلاقاً؛ `activate()` يُرجع `ALREADY_ACTIVATED` بالتواريخ الأصلية.
- المدة **لا تُقرأ من طلب التفعيل** (طلب فيه `durationDays` أو `validUntil` يُتجاهل)؛ تأتي من إعداد `createRecordBuilder` فقط.
- سجل مخزَّن لا تطابق تواريخه المعادلة (تمديد يدوي، تحريك البداية، تغيير المدة وحدها) ← `PERIOD_TAMPERED` والطور `PERIOD_INVALID`، مع بقاء `activatedAt` الأصلي دون إعادة بدء العدّاد.
- الفشل قبل الكتابة (اسم مالك ناقص، رفض التحقق) لا يبدأ العدّاد؛ والبدء الفعلي من لحظة النجاح.
- ساعة خلف لحظة التفعيل: لا تُمنح أكثر من المدة الأصلية (`clockBehindStart`).

## حدود معلنة (مؤجَّلة عمداً)
- من يعدّل `durationDays` **و** `validUntil` معاً بقيمتين متسقتين يمرّ من فحص المعادلة؛ يُكشف بالتوقيع الرقمي في **3.2.5**.
- كشف رجوع الساعة بعد البدء ← **3.7**. حذف السجل نفسه واستعادته ← **3.2.6**. التخزين المحمي ← **3.2.5**.
- لم يُربط شيء بـ `main.cjs` (3.2.7). الربط لاحقاً:
  `createActivationManager({ ..., buildRecord: createRecordBuilder({ appVersion: app.getVersion() }) })`.

## اختبار القبول
`npm run test:license` ← 65 اختباراً (46 سابقة + 19 لهذا الجزء): صحة البداية والنهاية والأيام المتبقية على الحدود، نهاية الشهر والسنة الكبيسة، ثبات التواريخ عبر إعادة التشغيل، ومنع التمديد.
