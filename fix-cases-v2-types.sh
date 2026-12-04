#!/usr/bin/env bash
set -euo pipefail
cd /workspaces/SecureCaseDesk-Windows 2>/dev/null || true
F=src/modules/cases/cases-schema.ts
[ -f "$F" ] || { echo "❌ الملف $F غير موجود"; exit 1; }
cp "$F" "$F.bak-types" && echo "نسخة احتياطية: $F.bak-types"

python3 - <<'PYEOF'
p = 'src/modules/cases/cases-schema.ts'
s = open(p, encoding='utf-8').read()
a1 = "getAllAsync?<T>(sql: string, params?: unknown[]): Promise<T[]>;"
b1 = "getAllAsync?<T>(sql: string, ...params: any[]): Promise<T[]>; // متوافق مع expo-sqlite"
a2 = "getFirstAsync?<T>(sql: string, params?: unknown[]): Promise<T | null>;"
b2 = "getFirstAsync?<T>(sql: string, ...params: any[]): Promise<T | null>; // متوافق مع expo-sqlite"
if b1 in s and b2 in s:
    print("ℹ️ الإصلاح مطبّق مسبقاً")
elif a1 in s and a2 in s:
    open(p, 'w', encoding='utf-8').write(s.replace(a1, b1).replace(a2, b2))
    print("✅ تم تعديل CasesSchemaDb")
else:
    raise SystemExit("❌ لم أجد السطرين المتوقعين")
PYEOF

echo "▶ فحص TypeScript..."
npx tsc --noEmit
echo "✅ TypeScript: 0 أخطاء"
npm run test:cases-actions
npm run test:cases-migration
echo "🎉 القسم الأول جاهز"
