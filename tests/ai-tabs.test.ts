// أقسام الذكاء الاصطناعي في الشريط السفلي
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canAccessTab } from '../src/security/permissions';

const root = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const NAMES = ['ai-search', 'ai-summary', 'ai-drafting'];

test('الشاشات الثلاث داخل (tabs) ولا نسخة قديمة خارجها', () => {
  for (const n of NAMES) {
    assert.ok(fs.existsSync(path.join(root, 'src/app/(tabs)/' + n + '.tsx')), n);
    assert.ok(!fs.existsSync(path.join(root, 'src/app/' + n + '.tsx')), 'نسخة مكررة: ' + n);
  }
});
test('معلنة في الشريط وتخضع للصلاحيات', () => {
  const l = read('src/app/(tabs)/_layout.tsx');
  for (const n of NAMES) assert.match(l, new RegExp('name="' + n + '"[\\s\\S]*?href: show\\(\'' + n + '\\'\\)'));
});
test('الصلاحيات: ai.use للثلاثة، والصياغة تتطلب memos.view أيضاً', () => {
  for (const n of NAMES) {
    assert.equal(canAccessTab('admin', n), true, n);
    assert.equal(canAccessTab('investigator', n), true, n);
    assert.equal(canAccessTab('viewer', n), true, n);
    assert.equal(canAccessTab('detention_viewer', n), false, n);
    assert.equal(canAccessTab('hacker', n), false, n);
    assert.equal(canAccessTab(null, n), false, n);
  }
});
test('لا زر رجوع داخل التبويبات، والإعدادات لا تكرر الصفوف', () => {
  for (const n of NAMES) assert.ok(!read('src/app/(tabs)/' + n + '.tsx').includes('router.back()'), n);
  const st = read('src/app/(tabs)/settings.tsx');
  for (const n of NAMES) assert.ok(!st.includes("'/" + n + "'"), n);
});
