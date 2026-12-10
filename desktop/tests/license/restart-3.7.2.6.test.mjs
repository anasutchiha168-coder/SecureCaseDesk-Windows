// الجزء 3.7.2.6: اختبار الاسترجاع بإغلاق وإعادة تشغيل حقيقيين (كل جلسة عملية Node منفصلة، والتخزين ملفات على القرص).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const helper = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'session-3.7.2.6.cjs');
const T0 = Date.UTC(2026, 11, 10, 8); const HOUR = 3600000;

const session = (dir, now, actions) => JSON.parse(execFileSync(process.execPath, [helper, dir, String(now), actions.join(',')], { encoding: 'utf8' }));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'scd-3726-'));
const get = (r, a) => r.find((x) => x.a === a);

test('إغلاق ثم إعادة تشغيل: يُسترجع آخر وقت محفوظ والترخيص سليم', () => {
  const dir = fresh();
  const s1 = session(dir, T0, ['activate', 'refresh', `advance:${3 * HOUR}`, 'refresh', 'flush']);
  assert.equal(get(s1, 'flush').ok, true); assert.equal(get(s1, 'flush').time, T0 + 3 * HOUR);
  const lic = path.join(dir, 'pd', 'license.dat'); const h1 = sha(lic);

  const s2 = session(dir, T0 + 3 * HOUR + 60000, ['peek', 'refresh']);
  const pk = get(s2, 'peek'); const st = get(s2, 'refresh');
  assert.equal(pk.ok, true); assert.equal(pk.state, 'PRESENT'); assert.equal(pk.time, T0 + 3 * HOUR);
  assert.equal(st.allowed, true);
  assert.equal(st.licenseId, get(s1, 'refresh').licenseId); assert.equal(st.validUntil, get(s1, 'refresh').validUntil);
  assert.equal(sha(lic), h1, 'ملف الترخيص لم يتغيّر بالبايت');
});

test('بعد إعادة التشغيل: رجوع الساعة يُرفض، وflush لا يمحو الوقت المحفوظ، وتصحيحها يعيد التشغيل', () => {
  const dir = fresh();
  session(dir, T0, ['activate', `advance:${3 * HOUR}`, 'refresh', 'flush']);
  const lic = path.join(dir, 'pd', 'license.dat'); const h = sha(lic);
  const s = session(dir, T0 + HOUR, ['refresh', 'flush', 'peek']);
  assert.equal(get(s, 'refresh').allowed, false); assert.equal(get(s, 'refresh').reason, 'CLOCK_ROLLBACK');
  assert.equal(get(s, 'flush').ok, false);
  assert.equal(get(s, 'peek').time, T0 + 3 * HOUR, 'الوقت المحفوظ لم يتراجع');
  assert.equal(sha(lic), h, 'رفض الساعة لا يمسّ الترخيص');
  const ok = session(dir, T0 + 4 * HOUR, ['refresh', 'peek']);
  assert.equal(get(ok, 'refresh').allowed, true); assert.ok(get(ok, 'peek').time >= T0 + 3 * HOUR);
});

test('حذف ملف الساعة وحده: تبقى النسخ الأخرى فيُسترجع الوقت', () => {
  const dir = fresh();
  session(dir, T0, ['activate', `advance:${2 * HOUR}`, 'refresh', 'flush']);
  fs.rmSync(path.join(dir, 'pd', 'clock.mark'), { force: true });
  const s = session(dir, T0 + 2 * HOUR + 1000, ['peek', 'refresh']);
  assert.equal(get(s, 'peek').ok, true); assert.equal(get(s, 'peek').time, T0 + 2 * HOUR);
  assert.equal(get(s, 'refresh').allowed, true);
});

test('إتلاف كل نسخ الساعة: يُرفض التشغيل ولا يتلف ملف الترخيص', () => {
  const dir = fresh();
  session(dir, T0, ['activate', `advance:${HOUR}`, 'refresh', 'flush']);
  const lic = path.join(dir, 'pd', 'license.dat'); const h = sha(lic);
  fs.writeFileSync(path.join(dir, 'pd', 'clock.mark'), '{"t":1,"tag":"x"}');
  const sec = JSON.parse(fs.readFileSync(path.join(dir, 'secure.json'), 'utf8'));
  sec.scd_license_clock = '{"t":1,"tag":"x"}'; fs.writeFileSync(path.join(dir, 'secure.json'), JSON.stringify(sec));
  const s = session(dir, T0 + 2 * HOUR, ['peek', 'refresh']);
  assert.equal(get(s, 'peek').ok, false); assert.equal(get(s, 'peek').code, 'CLOCK_MARK_TAMPERED');
  assert.equal(get(s, 'refresh').allowed, false);
  assert.equal(sha(lic), h, 'ملف الترخيص كما هو');
});
