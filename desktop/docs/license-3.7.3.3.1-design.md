]633;E;cat <<'DOC_A'\x0a# 3.7.3.3.1 — تصميم بنية التخزين الدائم ومكان حفظ البيانات\x0a\x0aالحالة: بانتظار الاعتماد (لا تغييرات برمجية في هذه المهمة).\x0a\x0a## 1. نتيجة المراجعة\x0aتخزين بيانات التفعيل الدائم المحمي **منفَّذ مسبقاً** (الأجزاء 3.2.3 و3.2.5 و3.6.4 و3.7.3.2). القرار: نعتمده ونبني عليه، ولا نُنشئ نظاماً موازياً لأن ذلك يخلق مصدرين للحقيقة ويهدد قاعدة "لا إعادة احتساب للثلاثين يوماً".\x0a\x0a### نتائج التحقق من الشيفرة (فحص آلي، قراءة فقط)\x0a| النتيجة | البند | الملف |\x0a|---|---|---|\x0aDOC_A\x0a;5d69bbb3-cbc1-41a2-b958-0c9ff3d43465]633;C# 3.7.3.3.1 — تصميم بنية التخزين الدائم ومكان حفظ البيانات

الحالة: بانتظار الاعتماد (لا تغييرات برمجية في هذه المهمة).

## 1. نتيجة المراجعة
تخزين بيانات التفعيل الدائم المحمي **منفَّذ مسبقاً** (الأجزاء 3.2.3 و3.2.5 و3.6.4 و3.7.3.2). القرار: نعتمده ونبني عليه، ولا نُنشئ نظاماً موازياً لأن ذلك يخلق مصدرين للحقيقة ويهدد قاعدة "لا إعادة احتساب للثلاثين يوماً".

### نتائج التحقق من الشيفرة (فحص آلي، قراءة فقط)
| النتيجة | البند | الملف |
|---|---|---|
| ✓ | منع التخزين داخل مجلد التثبيت | electron/lib/license-vault.cjs |
| ✓ | سجل license.dat في نسختين | electron/lib/license-vault.cjs |
| ✓ | تشفير AES-256-GCM | electron/lib/license-vault.cjs |
| ✓ | مرساة سجل Windows (HKCU) | electron/lib/license-vault.cjs |
| ✓ | مرساة DPAPI عبر safeStorage | electron/lib/license-vault.cjs |
| ✓ | حفظ ذرّي (ملف مؤقت + rename) | electron/lib/license-vault.cjs |
| ✓ | حقل licenseId | electron/lib/license-record.cjs |
| ✓ | حقل activatedAt (التفعيل الأول) | electron/lib/license-record.cjs |
| ✓ | حقول validFrom / validUntil | electron/lib/license-record.cjs |
| ✓ | حقل status | electron/lib/license-record.cjs |
| ✓ | installationId + activatedAt ثابتان | electron/lib/license-record.cjs |
| ✓ | DPAPI مستوى الجهاز LocalMachine | electron/lib/installation-id.cjs |
| ✓ | ضبط صلاحيات icacls على ملف المعرّف | electron/lib/installation-id.cjs |
| ✓ | قاعدة البيانات داخل userData\documents | electron/lib/db-service.cjs |
| ✓ | المرفقات داخل userData\documents | electron/main.cjs |
| ✓ | المثبّت لا يحذف بيانات التطبيق | electron-builder.config.cjs |
| ✓ | رفض سجل محذوف مع بقاء مرساة | electron/lib/license-vault.cjs |
| ✓ | أداة الاسترداد الإداري | scripts/license-recover.mjs |

## 2. أماكن التخزين المعتمدة
| العنصر | المكان | الحماية |
|---|---|---|
| license.dat (السجل) | %ProgramData%\SecureCaseDesk + %APPDATA%\SecureCaseDesk (نسختان) | AES-256-GCM |
| license.mark / clock.mark / ledger.mark | %ProgramData%\SecureCaseDesk | HMAC |
| license.ledger (دفتر التجديدات) | نسختان كما أعلاه | AES-256-GCM |
| install.anchor (معرّف التثبيت) | %ProgramData%\SecureCaseDesk | DPAPI مستوى الجهاز + ACL |
| مراسي DPAPI (scd_license_marker...) | %APPDATA%\SecureCaseDesk\secure\items.json | DPAPI مستوى المستخدم (safeStorage) |
| مراسي السجل | HKCU\Software\SecureCaseDesk | HMAC |
| القاعدة والمرفقات | %APPDATA%\SecureCaseDesk\documents (SQLite + مرفقات) | منفصلة تماماً عن الترخيص |

## 3. بنية البيانات (الحقول المطلوبة موجودة)
schema=2 | licenseId | installationId | activatedAt | validFrom | validUntil | durationDays | status | ownerName | allowedVersion.
- installationId وactivatedAt ثابتان بعد أول تفعيل (IMMUTABLE).
- لا تُغيَّر الصيغة ولا الحقول في هذه المرحلة.

## 4. نطاق حماية DPAPI (يحتاج قرارك)
| النطاق | الاستعمال | الخطر |
|---|---|---|
| LocalMachine | ملفات %ProgramData% المشتركة (install.anchor حالياً) | يفكّه أي حساب على نفس الجهاز: مناسب للترخيص |
| CurrentUser (safeStorage) | مرساة مساعدة فقط | حساب Windows آخر لا يستطيع فكّها |

**التوصية:** مستوى الجهاز هو الأساس. وبما أن مفتاح AES مشتق من MachineGuid + معرّف التثبيت (وليس من حساب المستخدم) فلا تتعطل التراخيص عند تغيير حساب Windows. مرساة CurrentUser تُعامَل عند تعذّر فكّها على أنها "غير متاحة" وليست "عبثاً". يجب إثبات ذلك باختبار بحسابَي Windows في 3.7.3.3.5.

## 5. صلاحيات الملفات (للتنفيذ في 3.7.3.3.2)
- الصلاحيات الحالية مضبوطة على install.anchor فقط.
- المقترح لملفات ProgramData الأخرى: SYSTEM وAdministrators كاملة، Users تعديل. السبب: أي حساب قد يجدّد الترخيص. سلامة الملف مضمونة بـ AES-GCM وHMAC والمراسي وليس بالـ ACL.
- تُطبَّق على الملف المؤقت قبل إعادة التسمية، بـ SID ليعمل على Windows العربي. فشل ضبط الصلاحيات تحذير لا يوقف البرنامج.

## 6. سلامة النقل (ملاحظتك المهمة)
- لا حذف لأي بيانات قديمة.
- فشل أي نقل يُبقي القديم، والثلاثون يوماً لا تُعاد لأن activatedAt ثابت، ووجود مرساة بلا سجل = LICENSE_DELETED وليس تفعيلاً جديداً.
- لم أجد في الشيفرة مكان تخزين قديماً منفصلاً عن الخزنة الحالية. فإن لم تُغيَّر الصيغة، يتحول 3.7.3.3.3 إلى **فحص ترحيل وتحقق** لا نقل فعلي. وإن كانت لديك نسخ قديمة منتشرة بمكان آخر، أخبرني بمكانها قبل الاعتماد.

## 7. القرارات المطلوب اعتمادها
1. اعتماد الخزنة الحالية كتخزين دائم دون مجلد جديد.
2. DPAPI على مستوى الجهاز أساساً، وCurrentUser مساعد فقط.
3. صلاحيات ProgramData كما في البند 5.
4. عدم تغيير صيغة السجل، وتحويل 3.7.3.3.3 إلى فحص ترحيل.

اختبار القبول: اعتماد الموقع والبنية ونطاق الحماية قبل بدء 3.7.3.3.2.
