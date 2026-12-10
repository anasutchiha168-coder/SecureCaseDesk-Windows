#!/usr/bin/env bash
# 3.7.3.3.5 — تشغيل الاختبارات النهائية بأمان: بلا set -e، بلا exit في الطرفية، كل أمر بمهلة، والمخرجات في ملفات.
D="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; cd "$D" || exit 1
TS="$(date +%Y%m%d-%H%M%S)"; BK="$D/backups/3.7.3.3.5-$TS"; LOG="$D/.test-logs-3.7.3.3.5"; mkdir -p "$BK" "$LOG"
echo ">> المشروع: $D"; echo ">> Node: $(node -v)"
PROT=(electron/lib electron/main.cjs electron/preload.cjs electron/channels.cjs)
hashes() { for p in "${PROT[@]}"; do find "$p" -type f 2>/dev/null; done | sort | xargs sha256sum 2>/dev/null; }
hashes > "$BK/before.sha256"; cp package.json "$BK/package.json" 2>/dev/null
echo ">> نسخة احتياطية: $BK"

# إضافة سكربت npm واحد فقط (إن لم يوجد)
timeout 20 node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));if(!p.scripts['test:license-storage-final']){p.scripts['test:license-storage-final']='node --test \"tests/license/license-final-3.7.3.3.5.test.mjs\"';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');console.log('>> أُضيف سكربت test:license-storage-final')}else console.log('>> السكربت موجود')" < /dev/null

echo ">> (1/3) اختبارات 3.7.3.3.5 ..."
timeout 240 node --test --test-reporter=tap --test-timeout=150000 tests/license/license-final-3.7.3.3.5.test.mjs > "$LOG/new.log" 2>&1 < /dev/null; echo "   رمز الخروج: $?"
grep -E "^# (tests|pass|fail|skipped|cancelled)" "$LOG/new.log" | tr '\n' ' '; echo
grep -E "^not ok" "$LOG/new.log" | head -10

echo ">> (2/3) ثبات: تكرار الاختبارات 3 مرات (القتل الحقيقي والتزامن) ..."
for i in 1 2 3; do timeout 240 node --test --test-reporter=tap --test-timeout=150000 tests/license/license-final-3.7.3.3.5.test.mjs > "$LOG/rep$i.log" 2>&1 < /dev/null; echo "   مرة $i: $(grep -E '^# (pass|fail)' "$LOG/rep$i.log" | tr '\n' ' ')"; done

echo ">> (3/3) انحدار كل اختبارات الترخيص ..."
timeout 600 node --test --test-reporter=tap --test-timeout=300000 "tests/license/*.test.mjs" > "$LOG/reg.log" 2>&1 < /dev/null; echo "   رمز الخروج: $?"
grep -E "^# (tests|pass|fail|skipped|cancelled)" "$LOG/reg.log" | tr '\n' ' '; echo

hashes > "$BK/after.sha256"
if diff -q "$BK/before.sha256" "$BK/after.sha256" > /dev/null; then echo ">> ملفات الشيفرة الإنتاجية: لم تتغير (بصمات مطابقة)"; echo "- ملفات إنتاجية تغيّرت بصماتها: لا شيء" > "$LOG/changed.md"
else echo ">> تحذير: تغيّرت بصمات:"; diff "$BK/before.sha256" "$BK/after.sha256" | head; { echo "- ملفات إنتاجية تغيّرت بصماتها:"; diff "$BK/before.sha256" "$BK/after.sha256" | sed 's/^/  /'; } > "$LOG/changed.md"; fi

mkdir -p docs
timeout 30 node scripts/license-final-report-3.7.3.3.5.mjs "$LOG/new.log" "$LOG/reg.log" "$BK" "$LOG/changed.md" "docs/license-3.7.3.3.5-report.md" < /dev/null
echo ">> التقرير: docs/license-3.7.3.3.5-report.md"
echo ">> انتهى. لا شيء يعمل في الخلفية. (الطرفية لم تُغلق)"
