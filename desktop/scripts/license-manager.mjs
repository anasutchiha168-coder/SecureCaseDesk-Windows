// الجزء 3.6.6 — SecureCaseDesk License Manager: أداة المالك المستقلة (واجهة محلية على 127.0.0.1 فقط، لا تدخل EXE).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const S = require('../electron/lib/license-owner-signature.cjs');
const L = require('./lib/license-issuer.cjs');
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const DAY = 86400000;
const fail = (m) => { throw new Error(m); };

export function createManager({ keys, version = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8')).version, now = Date.now } = {}) {
  const drafts = new Map();
  const abs = (f, what) => {
    const s = String(f || '').trim().replace(/^"|"$/g, '').replace(/^~(?=[\\/])/, os.homedir());
    if (!s) fail('حدّد ' + what);
    S.assertOutsideProject(s, root);
    return path.resolve(s);
  };
  const regPath = (i) => (i.registry ? abs(i.registry, 'الدفتر') : path.join(path.dirname(abs(i.key, 'المفتاح الخاص')), 'SCD-license-registry.jsonl'));
  const list = (i) => L.openRegistry(regPath(i)).read();
  // تقدير تاريخ الانتهاء الفعلي بنفس سياسة التجديد 3.6.4/3.6.5
  const currentEnd = (rows) => rows.reduce((end, e) => Math.max(end, Date.parse(e.issuedAt)) + e.durationDays * DAY, 0);

  // 3.6.8: رفض الإصدار يُسجَّل بجوار الدفتر
  const rejPath = (i) => path.join(path.dirname(regPath(i)), 'SCD-license-rejections.jsonl');
  const rejections = (i) => { try { return fs.readFileSync(rejPath(i), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } };
  function preview(i) {
    try { return previewRaw(i); } catch (e) {
      try { fs.appendFileSync(rejPath(i), JSON.stringify({ at: new Date(Number(now())).toISOString(), installationId: String(i.installationId || '').slice(0, 64), reason: String(e.message).slice(0, 200) }) + '\n'); } catch { /* لا يخفي سبب الرفض */ }
      throw e;
    }
  }

  function previewRaw(i) {
    abs(i.key, 'المفتاح الخاص');
    const rows = list(i);
    const installationId = String(i.installationId || '').trim();
    const start = i.start ? Date.parse(i.start) : Number(now());
    if (!Number.isFinite(start)) fail('تاريخ البداية غير صالح');
    let days = Number(i.days);
    if (i.end) {
      const end = Date.parse(i.end);
      if (!(end > start)) fail('تاريخ الانتهاء يجب أن يكون بعد البداية');
      days = Math.ceil((end - start) / DAY);
    }
    const prior = rows.filter((e) => e.installationId === installationId);
    if (i.mode === 'renew' && !prior.length) fail('لا يوجد ترخيص سابق لهذا التثبيت في الدفتر');
    if (i.mode !== 'renew' && prior.length) fail('هذا التثبيت له ترخيص سابق؛ اختر «تجديد»');
    const pem = fs.readFileSync(abs(i.key, 'المفتاح الخاص'), 'utf8');
    const opts = {
      keys, installationId, days, version: String(i.version || version).replace(/\s+/g, '') /* 3.6.7 */, ownerName: i.owner || undefined,
      validFrom: new Date(start).toISOString(),
    };
    const trial = L.issueLicense({ ...opts, privateKeyPem: pem, now }); // فحص كامل دون كتابة
    const customer = L.cleanCustomer(i.customer || prior.at(-1)?.customer);
    const draftId = crypto.randomUUID();
    drafts.clear();
    drafts.set(draftId, { input: i, opts: { ...opts, licenseId: trial.record.licenseId }, customer });
    const before = prior.length ? currentEnd(prior) : null;
    return {
      draftId, ...trial.record, customer, kid: trial.kid,
      previousUntil: before ? new Date(before).toISOString() : null,
      estimatedUntil: new Date(Math.max(before || 0, start) + days * DAY).toISOString(),
    };
  }

  function issue({ draftId, outDir }) {
    const d = drafts.get(draftId) || fail('اعرض بيانات الترخيص أولاً');
    const dir = abs(outDir, 'مجلد الحفظ');
    const issued = L.issueLicense({ ...d.opts, privateKeyPem: fs.readFileSync(abs(d.input.key, 'المفتاح الخاص'), 'utf8'), now });
    const reg = L.openRegistry(regPath(d.input));
    if (reg.has(issued.record.licenseId)) fail('معرّف الترخيص مستخدم من قبل');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, issued.record.licenseId + '.scdlic.json');
    fs.writeFileSync(file, issued.text, { flag: 'wx' });
    try { reg.append({ ...L.registryEntry(issued, d.customer, now), operation: d.input.mode === 'renew' ? 'RENEW' : 'ISSUE' }); } catch (e) { fs.unlinkSync(file); throw e; }
    drafts.delete(draftId);
    return { file, licenseId: issued.record.licenseId };
  }
  return { preview, issue, list, rejections, version };
}

const page = (token, d) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SecureCaseDesk License Manager</title>
<style>body{font:16px system-ui;max-width:640px;margin:auto;padding:16px}label{display:block;margin-top:10px}
input,select,button{font:inherit;width:100%;box-sizing:border-box;padding:8px}button{margin-top:14px}
table{width:100%;border-collapse:collapse;margin-top:12px}td{border:1px solid #999;padding:6px;overflow-wrap:anywhere}#msg{margin-top:12px;white-space:pre-wrap}</style>
<h2>SecureCaseDesk License Manager</h2>
<label>مسار المفتاح الخاص<input id="key" dir="ltr"></label>
<label>مجلد حفظ التراخيص<input id="outDir" dir="ltr"></label>
<button id="load">تحميل التراخيص السابقة</button>
<label>العملية<select id="mode"><option value="new">إصدار ترخيص جديد</option><option value="renew">تجديد ترخيص موجود</option></select></label>
<label>ترخيص للتجديد<select id="old"><option value="">—</option></select></label>
<label>معرّف التثبيت<input id="installationId" dir="ltr" placeholder="scd1-..."></label>
<label>وصف العميل (للدفتر)<input id="customer"></label>
<label>المدة بالأيام<input id="days" type="number" min="1" value="30"></label>
<label>تاريخ البداية (فارغ = الآن)<input id="start" type="datetime-local"></label>
<label>أو تاريخ الانتهاء (يحسب المدة بأيام كاملة)<input id="end" type="datetime-local"></label>
<label>الإصدارات المسموحة (2.2.6 = حتى هذا الإصدار | =2.2.0,=2.2.6 = محددة | 2.0.0-2.5.999 = نطاق)<input id="version" dir="ltr"></label>
<button id="preview">عرض البيانات</button><table id="data"></table>
<button id="issue" hidden>تأكيد وإصدار الملف</button><div id="msg"></div>
<script>
const T=${JSON.stringify(token)},D=${JSON.stringify(d).replace(/</g, '\\u003c')},$=(i)=>document.getElementById(i);
for(const k in D)$(k).value=D[k];
let draft,rows=[];
const val=()=>Object.fromEntries(['key','mode','installationId','customer','days','start','end','version'].map((k)=>[k,$(k).value]));
const api=async(a,b)=>{const r=await fetch('/api/'+a,{method:'POST',headers:{'x-token':T},body:JSON.stringify(b)});const j=await r.json();if(!r.ok)throw new Error(j.error);return j};
const run=(f)=>async()=>{$('msg').textContent='';try{await f()}catch(e){$('msg').textContent='✗ '+e.message}};
const reset=()=>{draft=null;$('issue').hidden=true;$('data').textContent=''};
document.addEventListener('input',reset);
$('load').onclick=run(async()=>{rows=await api('list',val());$('old').length=1;for(const e of rows)$('old').add(new Option((e.customer||e.installationId)+' | '+e.licenseId,e.licenseId));const rej=await api('rejections',val());$('data').textContent='';const add=(a,b)=>{const r=$('data').insertRow();r.insertCell().textContent=a;r.insertCell().textContent=b};for(const e of rows)add((e.operation==='RENEW'?'تجديد':'إصدار')+' '+e.issuedAt,[e.licenseId,e.customer||'—',e.installationId,e.durationDays+' يوماً','حتى '+e.validUntil,'الإصدار '+e.allowedVersion].join(' | '));for(const e of rej)add('رفض '+e.at,(e.installationId||'—')+' | '+e.reason);$('msg').textContent='عدد التراخيص: '+rows.length+' | المرفوضة: '+rej.length});
$('old').onchange=()=>{const e=rows.find((x)=>x.licenseId===$('old').value);if(!e)return;$('mode').value='renew';$('installationId').value=e.installationId;$('customer').value=e.customer||''};
$('preview').onclick=run(async()=>{reset();const p=await api('preview',val());draft=p.draftId;
const f=(s)=>s?new Date(s).toLocaleString('ar'):'—';
for(const [n,v] of [['معرّف الترخيص',p.licenseId],['معرّف التثبيت',p.installationId],['العميل',p.customer||'—'],['المدة (يوم)',p.durationDays],['البداية',f(p.validFrom)],['الانتهاء المكتوب في الملف',f(p.validUntil)],['الانتهاء السابق (تقديري)',f(p.previousUntil)],['الانتهاء بعد التطبيق (تقديري)',f(p.estimatedUntil)],['الإصدار المسموح',p.allowedVersion],['المفتاح',p.kid]]){const r=$('data').insertRow();r.insertCell().textContent=n;r.insertCell().textContent=v}
$('issue').hidden=false});
$('issue').onclick=run(async()=>{const r=await api('issue',{draftId:draft,outDir:$('outDir').value});reset();$('msg').textContent='✓ صدر الترخيص\\n'+r.file});
</script></html>`;

export function createServer(manager, token = crypto.randomBytes(24).toString('hex')) {
  const server = http.createServer((req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' }); res.end(body); };
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host || '')) return send(403, '{}');
    if (req.method === 'GET' && req.url === '/?t=' + token) {
      return send(200, page(token, { key: path.join(os.homedir(), 'SCD-owner-private.pem'), outDir: path.join(os.homedir(), 'SCD-licenses'), version: manager.version }), 'text/html');
    }
    if (req.method !== 'POST' || req.headers['x-token'] !== token) return send(403, '{}');
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 16384) req.destroy(); });
    req.on('end', () => {
      try {
        const fn = { '/api/list': manager.list, '/api/rejections': manager.rejections, '/api/preview': manager.preview, '/api/issue': manager.issue }[req.url];
        if (!fn) return send(404, '{}');
        send(200, JSON.stringify(fn(JSON.parse(body))));
      } catch (e) { send(400, JSON.stringify({ error: e.code === 'ENOENT' ? 'الملف غير موجود: ' + e.path : e.message })); }
    });
  });
  return { server, token };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { server, token } = createServer(createManager({ keys: S.loadPublicKeys() }));
  server.listen(Number(process.env.SCD_LM_PORT) || 4366, '127.0.0.1', () => console.log(`افتح الرابط في المتصفح (Ctrl+C للإيقاف):\nhttp://127.0.0.1:${server.address().port}/?t=${token}`));
}
