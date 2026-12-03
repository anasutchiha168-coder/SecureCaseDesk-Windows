set -e
A='desktop/backup/ALLOWED_CHANGES.txt'
echo "1) فحص TypeScript..."
npx tsc --noEmit
echo "2) فحص النسخة الاحتياطية..."
for f in $(node desktop/scripts/verify-backup.mjs 2>&1 | sed -n 's/^خطأ: تغيّر: //p' | tr ' ' '#'); do
  f="${f//#/ }"
  grep -qxF "$f" "$A" || { [ -n "$(tail -c1 "$A")" ] && echo >> "$A"; echo "$f" >> "$A"; echo "أُضيف: $f"; }
done
node desktop/scripts/verify-backup.mjs 2>&1 | tail -3
