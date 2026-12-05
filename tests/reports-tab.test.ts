// القسم 3: تبويب «التقارير والمستندات» المستقل
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { can, canAccessTab, firstAllowedTab } from '../src/security/permissions';

const root = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const walk = (d: string, out: string[] = []): string[] => {
  for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p, out) : out.push(p); }
  return out;
};

test('الشاشة موجودة مرة واحدة فقط داخل (tabs) ولا نسخة مكررة', () => {
  assert.ok(fs.existsSync(path.join(root, 'src/app/(tabs)/reports.tsx')));
  assert.ok(!fs.existsSync(path.join(root, 'src/app/reports.tsx')), 'نسخة قديمة تسبب تعارض المسار /reports');
  const hits = walk(path.join(root, 'src/app')).filter((f) => /[\\/]reports\.tsx$/.test(f));
  assert.equal(hits.length, 1);
});

test('الشاشة تحتفظ بكل وظائف التقارير (توليد/طباعة/مشاركة/حفظ/حذف/ذكاء/DOCX/PDF)', () => {
  const s = read('src/app/(tabs)/reports.tsx');
  for (const k of ['generateReport', 'listAvailableReports', 'deleteGeneratedReport', 'shareReportFile', 'printReport', 'saveReportToDevice', 'prepareReportAi', 'summarizeReportAi', 'reviewReportAi']) assert.ok(s.includes(k), 'مفقود: ' + k);
  assert.match(s, /export\s+default\s/);
  assert.ok(!s.includes('router.back()'), 'لا زر رجوع داخل تبويب');
});

test('التبويب معلن في الشريط السفلي بعد المذكرات وقبل المستخدمين ويخضع للصلاحيات', () => {
  const l = read('src/app/(tabs)/_layout.tsx');
  const names = [...l.matchAll(/Tabs\.Screen[\s\S]*?name="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.indexOf('reports') > names.indexOf('memos') && names.indexOf('reports') < names.indexOf('users'), names.join(','));
  assert.match(l, /name="reports"[\s\S]*?href: show\('reports'\)/);
  assert.match(l, /title: 'التقارير والمستندات'/);
});

test('صلاحية التبويب: كل دور يملك تقريراً واحداً على الأقل، ودور مجهول مرفوض', () => {
  for (const r of ['admin', 'investigator', 'viewer', 'detention_viewer']) assert.equal(canAccessTab(r, 'reports'), true, r);
  assert.equal(canAccessTab('hacker', 'reports'), false);
  assert.equal(canAccessTab(null, 'reports'), false);
  assert.equal(can('detention_viewer', 'cases.view'), false);
  assert.equal(firstAllowedTab('detention_viewer'), 'index');
});

test('روابط الوصول القديمة (/reports) ما زالت قائمة: الإعدادات والرئيسية', () => {
  assert.ok(read('src/app/(tabs)/settings.tsx').includes("go('/reports')"));
  assert.ok(read('src/app/(tabs)/index.tsx').includes("route: '/reports'"));
});
