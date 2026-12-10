// الجزء 3.2.2: ثبات معرّف التثبيت، ومقاومة الحذف/العبث/إعادة التثبيت.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createInstallationIdentity, fileAnchor, registryAnchor, ID_RE } = require('../../electron/lib/installation-id.cjs');
const { createActivationManager } = require('../../electron/lib/license-activation.cjs');

const GUID = '8f1c2d3e-aaaa-bbbb-cccc-0123456789ab';
const mem = (name, o = {}) => {
  const a = { name, text: null, writes: 0, failRead: false, failWrite: false, avail: true };
  a.available = () => a.avail;
  a.read = () => { if (a.failRead) throw new Error('io'); return a.text; };
  a.write = (t) => { if (a.failWrite) throw new Error('io'); a.text = t; a.writes++; };
  return Object.assign(a, o);
};
const trio = () => [mem('secure'), mem('file'), mem('registry')];
const mk = (anchors, o = {}) => createInstallationIdentity({ anchors, getMachineGuid: () => o.guid ?? GUID, now: () => o.now ?? Date.UTC(2026, 11, 10), ...o.extra });
const fail = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('تثبيت أول: معرّف بصيغة صحيحة ويُكتب في كل المراسي', () => {
  const an = trio(); const r = mk(an).resolve();
  assert.match(r.installationId, ID_RE);
  assert.equal(r.state, 'FRESH');
  assert.ok(an.every((a) => a.text && a.writes === 1));
  assert.match(r.displayCode, /^SCD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
});

test('ثبات الهوية: إعادة التشغيل (نسخة جديدة بنفس المراسي) تعطي المعرّف نفسه بلا كتابة', () => {
  const an = trio(); const a = mk(an).resolve();
  const b = mk(an).resolve();
  assert.equal(b.installationId, a.installationId);
  assert.equal(b.state, 'EXISTING');
  assert.ok(an.every((x) => x.writes === 1));
});

test('معرّفان لتثبيتين مختلفين (جهازان) مختلفان', () => {
  assert.notEqual(mk(trio(), { guid: 'machine-one-guid' }).resolve().installationId, mk(trio(), { guid: 'machine-two-guid' }).resolve().installationId);
});

test('لا يعتمد على اسم المستخدم: تغيّر USERNAME لا يغيّر شيئاً', () => {
  const an = trio(); const a = mk(an).resolve().installationId;
  const old = process.env.USERNAME; process.env.USERNAME = 'someone-else';
  try { assert.equal(mk(an).resolve().installationId, a); } finally { if (old === undefined) delete process.env.USERNAME; else process.env.USERNAME = old; }
});

test('إعادة التثبيت (حذف مجلد البيانات/التخزين الآمن) تُبقي المعرّف وترمّم المرساة', () => {
  const an = trio(); const a = mk(an).resolve().installationId;
  an[0].text = null; // حُذف secure
  const b = mk(an).resolve();
  assert.equal(b.installationId, a);
  assert.equal(b.state, 'RECOVERED');
  assert.deepEqual([...b.repaired], ['secure']);
  assert.ok(an[0].text);
});

test('بقاء مرساة واحدة تكفي لاستعادة المعرّف نفسه', () => {
  for (const keep of [0, 1, 2]) {
    const an = trio(); const a = mk(an).resolve().installationId;
    an.forEach((x, i) => { if (i !== keep) x.text = null; });
    assert.equal(mk(an).resolve().installationId, a);
  }
});

test('تعديل مرساة واحدة (عبث) لا يغيّر المعرّف وتُرمَّم', () => {
  const an = trio(); const a = mk(an).resolve().installationId;
  an[1].text = an[1].text.replace(/"id":"scd1-(.)/, (_, c) => '"id":"scd1-' + (c === 'f' ? 'e' : 'f'));
  const r = mk(an).resolve();
  assert.equal(r.installationId, a);
  assert.deepEqual([...r.repaired], ['file']);
});

test('تعارض مراسٍ صالحة: يفوز الأقدم ويُصلَح الباقي', () => {
  const old = trio(); const idOld = mk(old, { now: Date.UTC(2026, 0, 1) }).resolve().installationId;
  const young = trio(); mk(young, { now: Date.UTC(2026, 6, 1) }).resolve();
  const mixed = [old[0], young[1], young[2]];
  const r = mk(mixed).resolve();
  assert.equal(r.installationId, idOld);
  assert.equal(r.conflict, true);
  assert.equal(mixed[1].text, old[0].text);
});

test('كل المراسي الموجودة تالفة = رفض (لا معرّف جديد صامت)', () => {
  const an = trio(); mk(an).resolve();
  an.forEach((x) => { x.text = '{"x":1}'; });
  assert.equal(fail(() => mk(an).resolve()), 'INSTALLATION_ID_TAMPERED');
  const an2 = trio(); mk(an2).resolve();
  an2[0].text = 'garbage'; an2[1].text = null; an2[2].text = null;
  assert.equal(fail(() => mk(an2).resolve()), 'INSTALLATION_ID_TAMPERED');
});

test('مرساة غير قابلة للقراءة (مثل فشل DPAPI) مع غياب الباقي = رفض وليس معرّفاً جديداً', () => {
  const an = trio(); mk(an).resolve();
  an[1].text = null; an[2].text = null; an[0].failRead = true;
  assert.equal(fail(() => mk(an).resolve()), 'INSTALLATION_ID_TAMPERED');
});

test('نسخ بيانات من جهاز آخر: INSTALLATION_ID_MACHINE_MISMATCH', () => {
  const an = trio(); mk(an, { guid: 'other-machine-guid' }).resolve();
  assert.equal(fail(() => mk(an).resolve()), 'INSTALLATION_ID_MACHINE_MISMATCH');
});

test('بصمة الجهاز غير متاحة = فشل مغلق', () => {
  assert.equal(fail(() => createInstallationIdentity({ anchors: trio(), getMachineGuid: () => null }).resolve()), 'MACHINE_ID_UNAVAILABLE');
  assert.equal(fail(() => createInstallationIdentity({ anchors: trio(), getMachineGuid: () => { throw new Error('x'); } }).resolve()), 'MACHINE_ID_UNAVAILABLE');
});

test('مراسٍ غير متاحة تُتجاهل؛ ولا مرساة متاحة أو كتابة مستحيلة = رفض', () => {
  const an = trio(); an[2].avail = false;
  mk(an).resolve();
  assert.equal(an[2].writes, 0);
  const none = trio(); none.forEach((x) => { x.avail = false; });
  assert.equal(fail(() => mk(none).resolve()), 'INSTALLATION_ID_UNWRITABLE');
  const ro = trio(); ro.forEach((x) => { x.failWrite = true; });
  assert.equal(fail(() => mk(ro).resolve()), 'INSTALLATION_ID_UNWRITABLE');
});

test('فشل كتابة مرساة واحدة لا يمنع التثبيت ما دامت أخرى نجحت', () => {
  const an = trio(); an[0].failWrite = true;
  assert.equal(mk(an).resolve().state, 'FRESH');
});

test('مرساة ملف حقيقية على القرص: كتابة ذرّية واستعادة بعد الحذف', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scd-anchor-'));
  const f = fileAnchor(dir); const s = mem('secure');
  const a = mk([s, f]).resolve().installationId;
  assert.ok(fs.existsSync(path.join(dir, 'install.anchor')));
  assert.ok(!fs.existsSync(path.join(dir, 'install.anchor.tmp')));
  s.text = null;
  assert.equal(mk([s, fileAnchor(dir)]).resolve().installationId, a);
  fs.rmSync(path.join(dir, 'install.anchor'));
  assert.equal(mk([s, fileAnchor(dir)]).resolve().installationId, a);
});

test('مرساة السجل (reg.exe) بتنفيذ مزيّف: قراءة/كتابة/غياب', () => {
  let stored = null; const calls = [];
  const exec = (cmd, args) => {
    calls.push(args[0]);
    if (args[0] === 'query') {
      if (stored === null) { const e = new Error('nf'); e.status = 1; throw e; }
      return `\r\nHKEY_CURRENT_USER\\Software\\SecureCaseDesk\r\n    InstallAnchor    REG_SZ    ${stored}\r\n`;
    }
    stored = args[args.indexOf('/d') + 1];
    return '';
  };
  const reg = registryAnchor(exec, 'win32');
  assert.equal(reg.read(), null);
  const a = mk([mem('secure'), reg]).resolve().installationId;
  assert.ok(stored);
  assert.equal(mk([mem('secure'), registryAnchor(exec, 'win32')]).resolve().installationId, a);
  assert.equal(registryAnchor(exec, 'linux').available(), false);
});

test('تكامل مع 3.2.1: إعادة التثبيت بنفس المراسي = ALREADY_ACTIVATED بنفس التاريخ', async () => {
  const an = trio(); let rec = null;
  const store = { read: () => rec, createExclusive: (r) => { if (rec) return false; rec = r; return true; } };
  const m1 = createActivationManager({ store, getInstallationId: mk(an).getInstallationId, validateActivation: async () => true, now: () => Date.UTC(2026, 11, 10) });
  const first = await m1.activate({});
  an[0].text = null; // «إعادة تثبيت» تُفقد فيها مرساة
  const m2 = createActivationManager({ store, getInstallationId: mk(an).getInstallationId, validateActivation: async () => true, now: () => Date.UTC(2027, 0, 1) });
  const second = await m2.activate({});
  assert.equal(second.outcome, 'ALREADY_ACTIVATED');
  assert.equal(second.status.activatedAt, first.status.activatedAt);
});

test('النتيجة مجمّدة ومخزّنة: استدعاءان متتاليان يعطيان الكائن نفسه', () => {
  const id = mk(trio());
  const a = id.resolve();
  assert.equal(id.resolve(), a);
  assert.throws(() => { 'use strict'; a.installationId = 'x'; }, TypeError);
});
