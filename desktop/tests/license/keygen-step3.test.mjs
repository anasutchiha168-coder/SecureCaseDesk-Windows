// الخطوة 3 — لا توليد مفاتيح داخل البرنامج
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('مجلد electron (ما يدخل EXE) لا يحوي أي دالة توليد مفاتيح', () => {
  const root = new URL('../../electron/', import.meta.url).pathname;
  for (const f of fs.readdirSync(root, { recursive: true }).filter((n) => /\.(c|m)?js$/.test(n))) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /generateKeyPair|generateOwnerKeyPair|owner-keygen/, f);
  }
});
